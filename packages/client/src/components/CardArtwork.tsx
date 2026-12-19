import { useEffect, useState } from 'react';
import { getCachedMemoryImageUrl, loadCardImageUrl } from '../services/cardImageCache';

interface CardArtworkProps {
  visualId: number;
  faceDown?: boolean;
  small?: boolean;
  alt?: string;
  className?: string;
}

export function CardBackSvg({ className = '' }: { className?: string }) {
  const hasPos = /\b(absolute|fixed|sticky)\b/.test(className);
  return (
    <img
      src="/images/Carta-Dorso.jpg"
      alt="Dorso"
      draggable={false}
      className={`${hasPos ? '' : 'relative'} rounded-[4px] object-cover select-none ${className}`}
    />
  );
}

export function CardArtwork({ visualId, faceDown = false, small = false, alt = 'Card', className = '' }: CardArtworkProps) {
  const targetKey = !faceDown && visualId > 0 ? `${visualId}:${small ? 's' : 'f'}` : '';
  const [trackedKey, setTrackedKey] = useState(targetKey);
  const [src, setSrc] = useState<string | null>(() =>
    targetKey ? getCachedMemoryImageUrl(visualId, small) ?? null : null
  );

  if (trackedKey !== targetKey) {
    setTrackedKey(targetKey);
    setSrc(targetKey ? getCachedMemoryImageUrl(visualId, small) ?? null : null);
  }

  useEffect(() => {
    if (faceDown || !visualId || visualId <= 0) {
      setSrc(null);
      return;
    }
    const immediate = getCachedMemoryImageUrl(visualId, small);
    if (immediate) {
      setSrc(immediate);
      return;
    }
    let cancelled = false;
    loadCardImageUrl(visualId, small)
      .then((url) => {
        if (!cancelled) setSrc(url);
      })
      .catch(() => {
        if (!cancelled) setSrc(null);
      });
    return () => {
      cancelled = true;
    };
  }, [visualId, faceDown, small]);

  if (faceDown || !visualId || !src) {
    return <CardBackSvg className={className} />;
  }

  return (
    <img
      src={src}
      alt={alt}
      draggable={false}
      className={`rounded-[4px] object-cover select-none ${className}`}
    />
  );
}
