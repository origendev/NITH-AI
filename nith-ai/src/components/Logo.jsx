/** The transparent Nith AI mark, recolored for the active theme in CSS. */
export default function Logo({ size = 28, pulse = false, className = '' }) {
  return (
    <img
      src={`${import.meta.env.BASE_URL}nith-ai-logo.png`}
      alt="Nith AI"
      draggable={false}
      style={{ height: size, width: 'auto' }}
      className={`nith-logo select-none object-contain ${pulse ? 'animate-soft-pulse' : ''} ${className}`}
    />
  );
}
