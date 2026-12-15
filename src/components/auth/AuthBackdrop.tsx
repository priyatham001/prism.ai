import React from 'react';

/**
 * Photorealistic black & dark charcoal overcast cloud backdrop for PRISM AI Authentication,
 * continuing the natural storm atmosphere and subtle optical refraction without purple or neon clutter.
 */
export const AuthBackdrop: React.FC = () => {
  return (
    <div
      className="pointer-events-none fixed inset-0 overflow-hidden bg-[#060708]"
      aria-hidden="true"
    >
      {/* Natural Black & Charcoal Overcast Gradient */}
      <div
        className="absolute inset-0"
        style={{
          background:
            'radial-gradient(ellipse 80% 55% at 50% 8%, rgba(161, 161, 170, 0.14) 0%, transparent 60%), linear-gradient(180deg, #111316 0%, #090a0c 48%, #050607 100%)',
        }}
      />

      {/* Subtle Natural Monochrome Storm Cloud Layers */}
      <div
        className="prism-cloud-drift-slow absolute -top-28 -left-24 w-[62vw] max-w-[820px] h-[340px] rounded-full blur-[100px] opacity-38"
        style={{
          background:
            'radial-gradient(ellipse at center, rgba(113, 113, 122, 0.34) 0%, rgba(39, 39, 42, 0.2) 52%, transparent 76%)',
        }}
      />
      <div
        className="prism-cloud-drift-reverse absolute -top-20 -right-24 w-[64vw] max-w-[860px] h-[360px] rounded-full blur-[110px] opacity-36"
        style={{
          background:
            'radial-gradient(ellipse at center, rgba(82, 82, 91, 0.32) 0%, rgba(24, 24, 27, 0.22) 54%, transparent 76%)',
        }}
      />

      {/* Restrained Diagonal Seven-Colour Optical Prism Refraction */}
      <div
        className="absolute inset-0 opacity-[0.14]"
        style={{
          background:
            'linear-gradient(112deg, transparent 30%, rgba(255, 255, 255, 0.16) 40%, rgba(239, 68, 68, 0.14) 46%, rgba(249, 115, 22, 0.13) 49%, rgba(234, 179, 8, 0.12) 52%, rgba(34, 197, 94, 0.13) 55%, rgba(59, 130, 246, 0.14) 58%, rgba(99, 102, 241, 0.14) 61%, rgba(168, 85, 247, 0.13) 64%, transparent 74%)',
          filter: 'blur(46px)',
        }}
      />

      {/* Whisper-quiet Clear Glass Prism Geometry Outlines */}
      <svg
        viewBox="0 0 1440 900"
        preserveAspectRatio="xMidYMid slice"
        className="absolute inset-0 w-full h-full opacity-[0.12]"
      >
        <polygon
          points="240,120 80,430 400,430"
          fill="none"
          stroke="rgba(228, 228, 231, 0.45)"
          strokeWidth="0.8"
        />
        <polygon
          points="1210,480 1060,770 1360,770"
          fill="none"
          stroke="rgba(228, 228, 231, 0.4)"
          strokeWidth="0.8"
        />
        <line
          x1="0"
          y1="520"
          x2="540"
          y2="415"
          stroke="rgba(255,255,255,0.22)"
          strokeWidth="0.9"
        />
      </svg>

      {/* Soft Charcoal Photographic Vignette */}
      <div
        className="absolute inset-0"
        style={{
          background:
            'radial-gradient(circle at 50% 48%, transparent 36%, rgba(4, 5, 6, 0.78) 100%)',
        }}
      />
    </div>
  );
};
