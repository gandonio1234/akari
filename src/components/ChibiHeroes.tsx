import { memo } from "react";
import type { CharacterSummary } from "../types/anime";

interface ChibiHeroesProps {
  characters: CharacterSummary[];
}

/**
 * Renders 2–3 main heroes from AniList `characters(role: MAIN, perPage: 3)`
 * as circular stylized medallions cresting the top corner of an anime card.
 */
export const ChibiHeroes = memo(function ChibiHeroes({ characters }: ChibiHeroesProps) {
  const heroes = characters.filter((c) => Boolean(c.imageUrl)).slice(0, 3);
  if (heroes.length === 0) return null;

  return (
    <div
      className="pointer-events-auto flex items-center -space-x-2.5 transition-[margin] duration-150 ease-out group-hover:space-x-1"
      aria-label="Главные герои"
    >
      {heroes.map((hero, idx) => (
        <div
          key={hero.id}
          title={hero.nativeName ? `${hero.name} (${hero.nativeName})` : hero.name}
          className="relative"
          style={{ zIndex: heroes.length - idx }}
        >
          <img
            src={hero.imageUrl ?? undefined}
            alt={hero.name}
            loading="lazy"
            decoding="async"
            className="chibi-avatar h-9 w-9 bg-elevated ring-1 ring-gold/60 hover:scale-105"
          />
        </div>
      ))}
    </div>
  );
});
