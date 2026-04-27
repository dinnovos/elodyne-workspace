import { useEffect, useState } from "react";
import "./Splash.css";

interface Props {
  visible: boolean;
}

export function Splash({ visible }: Props) {
  const [mounted, setMounted] = useState(true);

  useEffect(() => {
    if (!visible) {
      const t = setTimeout(() => setMounted(false), 700);
      return () => clearTimeout(t);
    }
  }, [visible]);

  if (!mounted) return null;

  return (
    <div className={`ed-splash${!visible ? " is-fading" : ""}`}>
      <span className="ed-splash-wordmark">elodyne</span>
    </div>
  );
}
