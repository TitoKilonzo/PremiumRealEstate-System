/** A rotating arc on a faint track. */
export default function Spinner({ size = 48 }: { size?: number }) {
  return (
    <svg className="spinner-arc" width={size} height={size} viewBox="0 0 44 44" aria-hidden="true">
      <circle className="track" cx="22" cy="22" r="18" />
      <circle className="arc" cx="22" cy="22" r="18" />
    </svg>
  );
}
