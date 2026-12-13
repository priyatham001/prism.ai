import React from 'react';

interface IconProps {
  className?: string;
}

/**
 * PRISM AI geometric crystal triangular prism brand mark with seven-color spectrum facets.
 */
export const PrismLogoMark: React.FC<IconProps> = ({ className = 'w-8 h-8' }) => (
  <svg
    viewBox="0 0 40 36"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className={className}
    aria-hidden="true"
  >
    <defs>
      <linearGradient id="prismLeftFacet" x1="18" y1="2" x2="3" y2="33" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#FF3355" />
        <stop offset="45%" stopColor="#FF8424" />
        <stop offset="100%" stopColor="#BC5BFF" />
      </linearGradient>
      <linearGradient id="prismRightFacet" x1="20" y1="2" x2="37" y2="33" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#FFD93B" />
        <stop offset="52%" stopColor="#28E07E" />
        <stop offset="100%" stopColor="#2EA8FF" />
      </linearGradient>
      <linearGradient id="prismBaseFacet" x1="3" y1="33" x2="37" y2="33" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#BC5BFF" />
        <stop offset="48%" stopColor="#6366F1" />
        <stop offset="100%" stopColor="#2EA8FF" />
      </linearGradient>
    </defs>
    {/* Left facet */}
    <path d="M20 2L3.5 32.5L13.2 26.2L20 12.2V2Z" fill="url(#prismLeftFacet)" />
    {/* Right facet */}
    <path d="M20 2L36.5 32.5L26.8 26.2L20 12.2V2Z" fill="url(#prismRightFacet)" />
    {/* Bottom facet */}
    <path d="M3.5 32.5H36.5L26.8 26.2H13.2L3.5 32.5Z" fill="url(#prismBaseFacet)" />
    {/* Subtle crystal rim highlight */}
    <path
      d="M20 2L3.5 32.5H36.5L20 2Z"
      stroke="rgba(255,255,255,0.28)"
      strokeWidth="0.9"
      strokeLinejoin="round"
    />
  </svg>
);

export const GoogleIcon: React.FC<IconProps> = ({ className = 'w-[18px] h-[18px]' }) => (
  <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
    <path
      d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
      fill="#4285F4"
    />
    <path
      d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
      fill="#34A853"
    />
    <path
      d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
      fill="#FBBC05"
    />
    <path
      d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
      fill="#EA4335"
    />
  </svg>
);

export const GitHubIcon: React.FC<IconProps> = ({ className = 'w-[18px] h-[18px]' }) => (
  <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
    <path
      fillRule="evenodd"
      clipRule="evenodd"
      d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z"
    />
  </svg>
);

export const AppleIcon: React.FC<IconProps> = ({ className = 'w-[18px] h-[18px]' }) => (
  <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
    <path d="M16.365 1.43c0 1.14-.493 2.27-1.177 3.08-.744.9-1.99 1.57-2.987 1.57-.12 0-.23-.02-.3-.03-.01-.06-.04-.22-.04-.39 0-1.15.572-2.27 1.206-2.98.804-.94 2.142-1.64 3.248-1.68.03.13.05.28.05.43zm4.565 15.71c-.03.07-.463 1.58-1.518 3.12-.945 1.34-1.94 2.71-3.43 2.71-1.517 0-1.9-.88-3.63-.88-1.698 0-2.302.91-3.67.91-1.377 0-2.332-1.26-3.428-2.8-1.287-1.82-2.323-4.63-2.323-7.28 0-4.28 2.797-6.55 5.552-6.55 1.448 0 2.675.95 3.6.95.865 0 2.222-1.01 3.902-1.01.613 0 2.886.06 4.374 2.19-.13.09-2.383 1.37-2.383 4.19 0 3.26 2.854 4.42 2.955 4.45z" />
  </svg>
);

export const MicrosoftIcon: React.FC<IconProps> = ({ className = 'w-[17px] h-[17px]' }) => (
  <svg viewBox="0 0 21 21" className={className} aria-hidden="true">
    <rect x="1" y="1" width="9" height="9" fill="#F25022" />
    <rect x="11" y="1" width="9" height="9" fill="#7FBA00" />
    <rect x="1" y="11" width="9" height="9" fill="#00A4EF" />
    <rect x="11" y="11" width="9" height="9" fill="#FFB900" />
  </svg>
);
