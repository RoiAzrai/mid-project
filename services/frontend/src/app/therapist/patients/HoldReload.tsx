"use client";

import { useEffect } from "react";

import { holdReload } from "../../../lib/version-reload";

/** While it is on the page, the reload after a deploy waits: it would lose a password that is shown once. */
export function HoldReload() {
  useEffect(() => holdReload(), []);
  return null;
}
