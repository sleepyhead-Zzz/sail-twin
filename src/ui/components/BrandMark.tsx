/** The Vela-Sim sails. Same drawing as `public/favicon.svg` and the boot cover in `index.html`. */
export function BrandMark({ className }: { readonly className?: string }) {
  return (
    <svg viewBox="8 6 48 50" aria-hidden="true" className={className}>
      <path d="M31 8C42 17 49.5 29 52 44H31Z" fill="#f8fafc" />
      <path d="M27 16C20.5 24.5 15.5 33.5 13 44H27Z" fill="#fbbf77" />
      <path
        d="M10 51.5C17 47 23.5 47 31 50.5S45.5 54 54 48.5"
        fill="none"
        stroke="#67d3f5"
        strokeWidth="3.6"
        strokeLinecap="round"
      />
    </svg>
  );
}
