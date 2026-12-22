import { LoaderCircle } from "lucide-react";

import { cn } from "@/lib/cn";

/**
 * Shows that something slow is under way. Decorative: the words beside it say
 * what's happening. It stands still for anyone who asked for less motion.
 */
export function Spinner({ size = 15, className }: { size?: number; className?: string }) {
  return <LoaderCircle size={size} aria-hidden="true" className={cn("flex-none motion-safe:animate-spin", className)} />;
}
