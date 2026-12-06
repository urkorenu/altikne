import crypto from "node:crypto";
import type { AuthContext } from "./auth.ts";
import { getDb } from "./db.ts";
import { HttpError, logEvent } from "./security.ts";

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export type HouseholdMemberInfo = {
  userId: string;
  name: string;
  email: string;
  avatarUrl: string | null;
  role: string;
  joinedAt: string;
};

export type ActiveInviteInfo = {
  code: string;
  url: string;
  expiresAt: string;
};

export type InvitePreview = {
  code: string;
  householdId: string;
  householdName: string;
  ownerName: string;
  memberCount: number;
  expiresAt: string;
};

export async function listHouseholdMembers(
  householdId: string,
  origin: string,
): Promise<{ members: HouseholdMemberInfo[]; activeInvite: ActiveInviteInfo | null }> {
  const db = getDb();
  const members = (await db
    .prepare(
      `SELECT
         u.id AS "userId",
         u.name,
         u.email,
         u.avatar_url AS "avatarUrl",
         hm.role,
         hm.joined_at AS "joinedAt"
       FROM household_members hm
       JOIN users u ON u.id = hm.user_id
       WHERE hm.household_id = ?
       ORDER BY (hm.role = 'owner') DESC, hm.joined_at ASC`,
    )
    .all(householdId)) as HouseholdMemberInfo[];

  const nowIso = new Date().toISOString();
  const invite = (await db
    .prepare(
      `SELECT code, expires_at
       FROM household_invites
       WHERE household_id = ? AND expires_at > ?
       ORDER BY created_at DESC
       LIMIT 1`,
    )
    .get(householdId, nowIso)) as
    | { code: string; expires_at: string }
    | undefined;

  return {
    members,
    activeInvite: invite
      ? {
          code: invite.code,
          url: `${origin}/?invite=${encodeURIComponent(invite.code)}`,
          expiresAt: invite.expires_at,
        }
      : null,
  };
}

export async function createHouseholdInvite(
  auth: AuthContext,
  origin: string,
): Promise<ActiveInviteInfo> {
  const db = getDb();
  const code = crypto.randomBytes(12).toString("base64url");
  const now = new Date();
  const expiresAt = new Date(now.getTime() + INVITE_TTL_MS).toISOString();

  await db.prepare("DELETE FROM household_invites WHERE household_id = ?").run(
    auth.household.id,
  );
  await db.prepare(
    `INSERT INTO household_invites (code, household_id, created_by, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(code, auth.household.id, auth.user.id, expiresAt, now.toISOString());

  logEvent("info", "household_invite_created", {
    householdId: auth.household.id,
    userId: auth.user.id,
  });

  return {
    code,
    url: `${origin}/?invite=${encodeURIComponent(code)}`,
    expiresAt,
  };
}

export async function revokeHouseholdInvites(householdId: string): Promise<void> {
  await getDb()
    .prepare("DELETE FROM household_invites WHERE household_id = ?")
    .run(householdId);
}

export async function getInvitePreview(code: string): Promise<InvitePreview | null> {
  const clean = code.trim();
  if (!clean) {
    return null;
  }
  const db = getDb();
  const nowIso = new Date().toISOString();
  const row = (await db
    .prepare(
      `SELECT
         inv.code,
         inv.household_id AS "householdId",
         inv.expires_at AS "expiresAt",
         h.name AS "householdName",
         u.name AS "ownerName"
       FROM household_invites inv
       JOIN households h ON h.id = inv.household_id
       JOIN users u ON u.id = h.owner_user_id
       WHERE inv.code = ? AND inv.expires_at > ?
       LIMIT 1`,
    )
    .get(clean, nowIso)) as
    | {
        code: string;
        householdId: string;
        expiresAt: string;
        householdName: string;
        ownerName: string;
      }
    | undefined;

  if (!row) {
    return null;
  }

  const countRow = (await db
    .prepare(
      "SELECT COUNT(*) AS count FROM household_members WHERE household_id = ?",
    )
    .get(row.householdId)) as { count: number };

  return {
    ...row,
    memberCount: countRow.count,
  };
}

export async function joinHouseholdByInvite(
  auth: AuthContext,
  code: string,
  mergeItems = true,
): Promise<{ householdId: string; householdName: string; alreadyMember: boolean; mergedCount: number }> {
  const preview = await getInvitePreview(code);
  if (!preview) {
    throw new HttpError(404, "invite_invalid_or_expired");
  }

  if (preview.householdId === auth.household.id) {
    return {
      householdId: preview.householdId,
      householdName: preview.householdName,
      alreadyMember: true,
      mergedCount: 0,
    };
  }

  const db = getDb();
  const oldHouseholdId = auth.household.id;
  const targetHouseholdId = preview.householdId;
  const nowIso = new Date().toISOString();

  let mergedCount = 0;

  await db.transaction(async (tx) => {
    if (mergeItems) {
      // Copy custom product definitions into the shared household
      await tx.prepare(
        `INSERT INTO user_products (household_id, gtin14, barcode, name, manufacturer, quantity, unit, updated_at)
         SELECT ?, gtin14, barcode, name, manufacturer, quantity, unit, updated_at
         FROM user_products
         WHERE household_id = ?
         ON CONFLICT DO NOTHING`,
      ).run(targetHouseholdId, oldHouseholdId);

      // Merge inventory items (summing quantities if both households had the item)
      const oldItems = (await tx
        .prepare("SELECT * FROM inventory_items WHERE household_id = ?")
        .all(oldHouseholdId)) as Array<{
        gtin14: string;
        barcode: string;
        quantity: number;
        min_quantity: number;
        location: string;
        expiry_date: string | null;
        notes: string | null;
        updated_at: string;
      }>;

      for (const item of oldItems) {
        await tx.prepare(
          `INSERT INTO inventory_items (household_id, gtin14, barcode, quantity, min_quantity, location, expiry_date, notes, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(household_id, gtin14) DO UPDATE SET
             quantity = LEAST(9999, inventory_items.quantity + excluded.quantity),
             updated_at = excluded.updated_at`,
        ).run(
          targetHouseholdId,
          item.gtin14,
          item.barcode,
          item.quantity,
          item.min_quantity,
          item.location,
          item.expiry_date,
          item.notes,
          nowIso,
        );
        mergedCount += 1;
      }
    }

    // Move membership to the shared household
    await tx.prepare(
      `INSERT INTO household_members (household_id, user_id, role, joined_at)
       VALUES (?, ?, 'member', ?)
       ON CONFLICT DO NOTHING`,
    ).run(targetHouseholdId, auth.user.id, nowIso);

    await tx.prepare(
      "DELETE FROM household_members WHERE household_id = ? AND user_id = ?",
    ).run(oldHouseholdId, auth.user.id);

    // Re-point any personal MCP / OAuth tokens to the new shared household
    await tx.prepare("UPDATE api_tokens SET household_id = ? WHERE user_id = ?").run(
      targetHouseholdId,
      auth.user.id,
    );
    await tx.prepare(
      "UPDATE oauth_access_tokens SET household_id = ? WHERE user_id = ?",
    ).run(targetHouseholdId, auth.user.id);

    // Clean up old household if empty, or transfer ownership if someone else remains
    const remaining = (await tx
      .prepare(
        `SELECT user_id FROM household_members
         WHERE household_id = ?
         ORDER BY joined_at ASC
         LIMIT 1`,
      )
      .get(oldHouseholdId)) as { user_id: string } | undefined;

    if (!remaining) {
      await tx.prepare("DELETE FROM households WHERE id = ?").run(oldHouseholdId);
    } else if (auth.household.owner_user_id === auth.user.id) {
      await tx.prepare("UPDATE households SET owner_user_id = ? WHERE id = ?").run(
        remaining.user_id,
        oldHouseholdId,
      );
      await tx.prepare(
        "UPDATE household_members SET role = 'owner' WHERE household_id = ? AND user_id = ?",
      ).run(oldHouseholdId, remaining.user_id);
    }

    });

  logEvent("info", "household_joined", {
    userId: auth.user.id,
    householdId: targetHouseholdId,
    mergedCount,
  });

  return {
    householdId: targetHouseholdId,
    householdName: preview.householdName,
    alreadyMember: false,
    mergedCount,
  };
}

export async function removeOrLeaveHousehold(
  auth: AuthContext,
  targetUserId: string,
): Promise<void> {
  const isSelf = targetUserId === auth.user.id;
  if (!isSelf && auth.household.role !== "owner") {
    throw new HttpError(403, "only_owner_can_remove_members");
  }

  const db = getDb();
  const memberCount = (
    (await db
      .prepare(
        "SELECT COUNT(*) AS count FROM household_members WHERE household_id = ?",
      )
      .get(auth.household.id)) as { count: number }
  ).count;

  if (memberCount <= 1) {
    throw new HttpError(400, "cannot_leave_sole_member");
  }

  const targetUser = (await db
    .prepare("SELECT id, name FROM users WHERE id = ? LIMIT 1")
    .get(targetUserId)) as { id: string; name: string } | undefined;
  if (!targetUser) {
    throw new HttpError(404, "member_not_found");
  }

  const nowIso = new Date().toISOString();
  await db.transaction(async (tx) => {
    await tx.prepare(
      "DELETE FROM household_members WHERE household_id = ? AND user_id = ?",
    ).run(auth.household.id, targetUserId);

    // If the owner left, transfer ownership to the oldest remaining member
    if (auth.household.owner_user_id === targetUserId) {
      const nextOwner = (await tx
        .prepare(
          `SELECT user_id FROM household_members
           WHERE household_id = ?
           ORDER BY joined_at ASC
           LIMIT 1`,
        )
        .get(auth.household.id)) as { user_id: string } | undefined;
      if (nextOwner) {
        await tx.prepare("UPDATE households SET owner_user_id = ? WHERE id = ?").run(
          nextOwner.user_id,
          auth.household.id,
        );
        await tx.prepare(
          "UPDATE household_members SET role = 'owner' WHERE household_id = ? AND user_id = ?",
        ).run(auth.household.id, nextOwner.user_id);
      }
    }

    // Provision a fresh personal household for the removed/departed user
    const newHhId = `hh_${crypto.randomBytes(12).toString("hex")}`;
    const firstName = targetUser.name.trim().split(/\s+/)[0];
    const hhName = firstName ? `המזווה של ${firstName}` : "המזווה שלי";
    await tx.prepare(
      `INSERT INTO households (id, name, owner_user_id, created_at)
       VALUES (?, ?, ?, ?)`,
    ).run(newHhId, hhName, targetUser.id, nowIso);
    await tx.prepare(
      `INSERT INTO household_members (household_id, user_id, role, joined_at)
       VALUES (?, ?, 'owner', ?)`,
    ).run(newHhId, targetUser.id, nowIso);

    await tx.prepare("UPDATE api_tokens SET household_id = ? WHERE user_id = ?").run(
      newHhId,
      targetUser.id,
    );
    await tx.prepare(
      "UPDATE oauth_access_tokens SET household_id = ? WHERE user_id = ?",
    ).run(newHhId, targetUser.id);

    });

  logEvent("info", isSelf ? "household_left" : "household_member_removed", {
    householdId: auth.household.id,
    targetUserId,
    actorUserId: auth.user.id,
  });
}
