import Link from "next/link";

// Same mark as PixelUp, with a play triangle cut into the large square for video.
export default function Logo() {
  return (
    <Link href="/" className="flex items-center gap-2" aria-label="FRAMEUP 홈">
      <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden>
        <defs>
          <linearGradient id="logo-g" x1="0" y1="1" x2="1" y2="0">
            <stop offset="0" stopColor="#ff9a3d" />
            <stop offset="0.55" stopColor="#ff5f7e" />
            <stop offset="1" stopColor="#e0459b" />
          </linearGradient>
        </defs>
        <rect x="1" y="13" width="8" height="8" rx="2" fill="url(#logo-g)" opacity="0.55" />
        <rect x="6" y="1" width="15" height="15" rx="3.5" fill="url(#logo-g)" />
        <path d="M11.5 5.5v6l5-3z" fill="#fff" />
      </svg>
      <span className="text-[17px] font-extrabold tracking-[0.08em]">
        FRAME<span className="text-gradient">UP</span>
      </span>
    </Link>
  );
}
