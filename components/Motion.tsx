"use client";

import { MotionConfig } from "motion/react";
import type { ReactNode } from "react";

// Soft, floaty defaults for every motion component; honours prefers-reduced-motion.
export function MotionProvider({ children }: { children: ReactNode }) {
  return (
    <MotionConfig reducedMotion="user" transition={{ type: "spring", stiffness: 260, damping: 30 }}>
      {children}
    </MotionConfig>
  );
}
