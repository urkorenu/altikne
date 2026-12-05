import { useRef, useState } from "react";
import { ApiError, LOCATIONS } from "../lib/products";
import {
  compressReceiptImage,
  importReceiptItems,
  parseReceiptPhoto,
  type ParsedReceiptItem,
} from "../lib/receipts";