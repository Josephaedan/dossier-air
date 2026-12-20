import { cn } from "@/lib/cn";

/** Dossier Air's mark, as in src/app/icon.svg: Dossier's "D" with a cloud over its bottom right, for running without a server of your own (#41). In the primary colours, so it turns light in the dark scheme; the cloud's outline in the tile's colour cuts it out of the D. Decorative: put the name next to it. */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" aria-hidden="true" className={cn("size-8 shrink-0", className)}>
      <rect width="64" height="64" rx="14.08" className="fill-primary" />
      <path
        className="fill-on-primary"
        transform="matrix(0.02844 0 0 -0.02844 10.214 51.200)"
        d="M1179.8 691.9Q1179.8 974 1032.5 1107.7Q885.3 1241.3 625.7 1241.3H354.9L338.3 1350H674.8Q936.6 1350 1111 1279.8Q1285.4 1209.6 1372.4 1068.2Q1459.5 926.8 1459.5 714.2Q1459.5 486.8 1357.2 327.4Q1254.8 168 1077.9 84Q900.9 0 678.3 0H338.3L354.9 108.7H646.1Q807.3 108.7 927.1 168.3Q1047 227.8 1113.4 356.5Q1179.8 485.1 1179.8 691.9ZM72.3 0V41L223.4 95.9V1254.2L72.3 1308.9V1350H489.4V0Z"
      />
      <path
        className="fill-on-primary stroke-primary"
        strokeWidth={5}
        strokeLinejoin="round"
        paintOrder="stroke"
        d="M39.7 56.1A4.5 4.5 0 0 1 39.25 47.1A6.75 6.75 0 0 1 51.85 44.85A5.67 5.67 0 0 1 54.1 56.1Z"
      />
    </svg>
  );
}
