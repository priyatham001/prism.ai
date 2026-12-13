import React from 'react';

const ATMOSPHERIC_PARTICLES = [
  { left: '12%', top: '18%', size: 2.5, delay: '0s', duration: '14s', color: 'rgba(147, 197, 253, 0.55)' },
  { left: '26%', top: '74%', size: 2, delay: '2.5s', duration: '17s', color: 'rgba(196, 181, 253, 0.45)' },
  { left: '38%', top: '28%', size: 1.8, delay: '4.1s', duration: '15s', color: 'rgba(255, 255, 255, 0.42)' },
  { left: '64%', top: '16%', size: 2.4, delay: '1.2s', duration: '16s', color: 'rgba(244, 114, 182, 0.42)' },
  { left: '78%', top: '34%', size: 2, delay: '3.4s', duration: '19s', color: 'rgba(56, 189, 248, 0.48)' },
  { left: '86%', top: '68%', size: 2.6, delay: '0.8s', duration: '15s', color: 'rgba(167, 139, 250, 0.48)' },
  { left: '18%', top: '52%', size: 1.6, delay: '5.0s', duration: '18s', color: 'rgba(253, 224, 71, 0.35)' },
  { left: '72%', top: '82%', size: 2.1, delay: '2.0s', duration: '16s', color: 'rgba(52, 211, 153, 0.38)' },
  { left: '49%', top: '11%', size: 1.8, delay: '3.8s', duration: '20s', color: 'rgba(255, 255, 255, 0.4)' },
  { left: '91%', top: '22%', size: 2, delay: '1.7s', duration: '17s', color: 'rgba(129, 140, 248, 0.48)' },
];

/**
 * Atmospheric PRISM AI authentication backdrop continuing the intro's
 * deep navy-blue & purple clouds, subtle crystal reflections, and soft seven-color refraction.
 */
export const AuthBackdrop: React.FC = () => {
  return (
    <div
      className="pointer-events-none fixed inset-0 overflow-hidden bg-[#040712]"
      aria-hidden="true"
    >
      {/* Base Deep Navy to Dark Purple Atmospheric Sky */}
      <div
        className="absolute inset-0"
        style={{
          background:
            'radial-gradient(ellipse 85% 65% at 22% 14%, rgba(37, 99, 235, 0.22) 0%, transparent 58%), radial-gradient(ellipse 80% 60% at 82% 18%, rgba(126, 34, 206, 0.26) 0%, transparent 56%), radial-gradient(ellipse 65% 55% at 74% 86%, rgba(190, 24, 93, 0.14) 0%, transparent 55%), linear-gradient(180deg, #060b1e 0%, #050816 52%, #070515 100%)',
        }}
      />

      {/* Subtle Floating Volumetric Cloud Banks */}
      <div
        className="prism-cloud-drift-slow absolute -top-28 -left-24 w-[62vw] max-w-[820px] h-[340px] rounded-full blur-[90px] opacity-40"
        style={{
          background:
            'radial-gradient(ellipse at center, rgba(59, 130, 246, 0.36) 0%, rgba(79, 70, 229, 0.18) 48%, transparent 74%)',
        }}
      />
      <div
        className="prism-cloud-drift-reverse absolute -top-20 -right-24 w-[64vw] max-w-[860px] h-[360px] rounded-full blur-[100px] opacity-42"
        style={{
          background:
            'radial-gradient(ellipse at center, rgba(168, 85, 247, 0.34) 0%, rgba(236, 72, 153, 0.16) 52%, transparent 76%)',
        }}
      />
      <div
        className="prism-cloud-drift-slow absolute -bottom-32 left-1/4 w-[55vw] max-w-[740px] h-[280px] rounded-full blur-[95px] opacity-30"
        style={{
          background:
            'radial-gradient(ellipse at center, rgba(30, 64, 175, 0.35) 0%, rgba(88, 28, 135, 0.22) 55%, transparent 76%)',
        }}
      />

      {/* Soft Diagonal Seven-Colour Prismatic Light Refraction Behind Auth Card */}
      <div
        className="absolute inset-0 opacity-[0.22]"
        style={{
          background:
            'linear-gradient(112deg, transparent 28%, rgba(255, 255, 255, 0.18) 38%, rgba(255, 51, 85, 0.16) 45%, rgba(255, 132, 36, 0.14) 48%, rgba(255, 217, 59, 0.13) 51%, rgba(40, 224, 126, 0.14) 54%, rgba(46, 168, 255, 0.16) 57%, rgba(99, 102, 241, 0.16) 60%, rgba(188, 91, 255, 0.15) 63%, transparent 74%)',
          filter: 'blur(42px)',
        }}
      />

      {/* Subtle Crystalline Geometric Facet Reflections (Whisper-quiet architectural glass lines) */}
      <svg
        viewBox="0 0 1440 900"
        preserveAspectRatio="xMidYMid slice"
        className="absolute inset-0 w-full h-full opacity-[0.14]"
      >
        <defs>
          <linearGradient id="authCrystalEdge" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#93c5fd" stopOpacity="0.45" />
            <stop offset="50%" stopColor="#ffffff" stopOpacity="0.2" />
            <stop offset="100%" stopColor="#c084fc" stopOpacity="0.4" />
          </linearGradient>
        </defs>
        <polygon
          points="240,120 80,430 400,430"
          fill="none"
          stroke="url(#authCrystalEdge)"
          strokeWidth="0.8"
        />
        <polygon
          points="1210,480 1060,770 1360,770"
          fill="none"
          stroke="url(#authCrystalEdge)"
          strokeWidth="0.8"
        />
        <line
          x1="0"
          y1="520"
          x2="540"
          y2="415"
          stroke="rgba(255,255,255,0.22)"
          strokeWidth="1"
        />
      </svg>

      {/* Very Gentle Drifting Atmospheric Light Particles */}
      {ATMOSPHERIC_PARTICLES.map((p, idx) => (
        <span
          key={idx}
          className="prism-particle-float absolute rounded-full"
          style={{
            left: p.left,
            top: p.top,
            width: `${p.size}px`,
            height: `${p.size}px`,
            backgroundColor: p.color,
            boxShadow: `0 0 ${p.size * 4}px ${p.color}`,
            animationDelay: p.delay,
            animationDuration: p.duration,
          }}
        />
      ))}

      {/* Soft Vignette */}
      <div
        className="absolute inset-0"
        style={{
          background:
            'radial-gradient(circle at 50% 48%, transparent 35%, rgba(4, 7, 18, 0.72) 100%)',
        }}
      />
    </div>
  );
};
