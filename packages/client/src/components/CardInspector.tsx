import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ATTRIBUTE, CARD_TYPE } from '@yugi/shared';
import { CardArtwork } from './CardArtwork';
import { loadLocalizedCardMeta } from '../services/cardImageCache';

interface CardInspectorProps {
  code: number;
  visualId: number;
  fallbackName?: string;
  effectiveName?: string;
  fallbackDesc?: string;
  atk?: number;
  baseAtk?: number;
  def?: number;
  baseDef?: number;
  level?: number;
  type?: number;
  baseType?: number;
  attribute?: number;
  baseAttribute?: number;
  race?: number;
  baseRace?: number;
}

const ATTR_LABELS: Record<number, { es: string; en: string }> = {
  [ATTRIBUTE.EARTH]: { es: 'TIERRA', en: 'EARTH' },
  [ATTRIBUTE.WATER]: { es: 'AGUA', en: 'WATER' },
  [ATTRIBUTE.FIRE]: { es: 'FUEGO', en: 'FIRE' },
  [ATTRIBUTE.WIND]: { es: 'VIENTO', en: 'WIND' },
  [ATTRIBUTE.LIGHT]: { es: 'LUZ', en: 'LIGHT' },
  [ATTRIBUTE.DARK]: { es: 'OSCURIDAD', en: 'DARK' },
  [ATTRIBUTE.DIVINE]: { es: 'DIVINO', en: 'DIVINE' },
};

const RACE_LABELS: Array<[number, string, string]> = [
  [0x1, 'Guerrero', 'Warrior'],
  [0x2, 'Lanzador de Conjuros', 'Spellcaster'],
  [0x4, 'Hada', 'Fairy'],
  [0x8, 'Demonio', 'Fiend'],
  [0x10, 'Zombi', 'Zombie'],
  [0x20, 'Máquina', 'Machine'],
  [0x40, 'Aqua', 'Aqua'],
  [0x80, 'Piro', 'Pyro'],
  [0x100, 'Roca', 'Rock'],
  [0x200, 'Bestia Alada', 'Winged Beast'],
  [0x400, 'Planta', 'Plant'],
  [0x800, 'Insecto', 'Insect'],
  [0x1000, 'Trueno', 'Thunder'],
  [0x2000, 'Dragón', 'Dragon'],
  [0x4000, 'Bestia', 'Beast'],
  [0x8000, 'Guerrero-Bestia', 'Beast-Warrior'],
  [0x10000, 'Dinosaurio', 'Dinosaur'],
  [0x20000, 'Pez', 'Fish'],
  [0x40000, 'Serpiente Marina', 'Sea Serpent'],
  [0x80000, 'Reptil', 'Reptile'],
  [0x100000, 'Psíquico', 'Psychic'],
  [0x200000, 'Bestia Divina', 'Divine-Beast'],
  [0x800000, 'Wyrm', 'Wyrm'],
  [0x1000000, 'Ciberso', 'Cyberse'],
  [0x2000000, 'Ilusión', 'Illusion'],
];

function formatCardType(type: number | undefined, isEs: boolean): string {
  if (!type) return '';
  const parts: string[] = [];
  if (type & CARD_TYPE.MONSTER) parts.push(isEs ? 'Monstruo' : 'Monster');
  else if (type & CARD_TYPE.SPELL) parts.push(isEs ? 'Mágica' : 'Spell');
  else if (type & CARD_TYPE.TRAP) parts.push(isEs ? 'Trampa' : 'Trap');

  if (type & CARD_TYPE.NORMAL) parts.push('Normal');
  if (type & CARD_TYPE.EFFECT) parts.push(isEs ? 'Efecto' : 'Effect');
  if (type & CARD_TYPE.FUSION) parts.push(isEs ? 'Fusión' : 'Fusion');
  if (type & CARD_TYPE.RITUAL) parts.push('Ritual');
  if (type & CARD_TYPE.SYNCHRO) parts.push(isEs ? 'Sincronía' : 'Synchro');
  if (type & CARD_TYPE.XYZ) parts.push('Xyz');
  if (type & CARD_TYPE.PENDULUM) parts.push(isEs ? 'Péndulo' : 'Pendulum');
  if (type & CARD_TYPE.LINK) parts.push('Link');
  if (type & CARD_TYPE.FLIP) parts.push(isEs ? 'Volteo' : 'Flip');
  if (type & CARD_TYPE.TUNER) parts.push(isEs ? 'Cantante' : 'Tuner');
  if (type & CARD_TYPE.QUICKPLAY) parts.push(isEs ? 'Juego Rápido' : 'Quick-Play');
  if (type & CARD_TYPE.CONTINUOUS) parts.push(isEs ? 'Continua' : 'Continuous');
  if (type & CARD_TYPE.EQUIP) parts.push(isEs ? 'Equipo' : 'Equip');
  if (type & CARD_TYPE.FIELD) parts.push(isEs ? 'Campo' : 'Field');
  if (type & CARD_TYPE.COUNTER) parts.push(isEs ? 'Contraefecto' : 'Counter');
  return parts.join(' / ');
}

function formatRace(race: number | undefined, isEs: boolean): string {
  if (!race) return '';
  const found = RACE_LABELS.find(([bit]) => (race & bit) !== 0);
  return found ? (isEs ? found[1] : found[2]) : '';
}

export function CardInspector({
  code,
  visualId,
  fallbackName,
  effectiveName,
  fallbackDesc,
  atk,
  baseAtk,
  def,
  baseDef,
  level,
  type,
  baseType,
  attribute,
  baseAttribute,
  race,
  baseRace,
}: CardInspectorProps) {
  const { i18n } = useTranslation();
  const isEs = i18n.language.startsWith('es');
  const lang = isEs ? 'es' : 'en';
  const [meta, setMeta] = useState<{ name: string; desc: string } | null>(null);

  useEffect(() => {
    if (!code || code <= 0) {
      setMeta(null);
      return;
    }
    let cancelled = false;
    loadLocalizedCardMeta(code, lang)
      .then((res) => {
        if (!cancelled) setMeta(res);
      })
      .catch(() => {
        if (!cancelled) setMeta(null);
      });
    return () => {
      cancelled = true;
    };
  }, [code, lang]);

  if (!code || code <= 0) {
    return (
      <div className="flex flex-col items-center justify-center h-full text-slate-500 text-xs p-4 text-center">
        <CardArtwork visualId={0} faceDown className="w-36 aspect-[421/614] mb-3 opacity-60" />
        <p>{isEs ? 'Pasa el cursor o haz clic sobre una carta para inspeccionarla' : 'Hover or click a card to inspect details'}</p>
      </div>
    );
  }

  const displayName = meta?.name || fallbackName || `#${code}`;
  const displayDesc = meta?.desc || fallbackDesc || '...';

  const typeChanged = baseType !== undefined && type !== undefined && type !== baseType;
  const attrChanged = baseAttribute !== undefined && attribute !== undefined && attribute !== baseAttribute;
  const raceChanged = baseRace !== undefined && race !== undefined && race !== baseRace;
  const atkChanged = baseAtk !== undefined && atk !== undefined && atk !== baseAtk;
  const defChanged = baseDef !== undefined && def !== undefined && def !== baseDef;
  const nameChanged = Boolean(effectiveName && effectiveName !== fallbackName);

  const typeLabel = formatCardType(type, isEs);
  const attrLabel = attribute && ATTR_LABELS[attribute] ? (isEs ? ATTR_LABELS[attribute].es : ATTR_LABELS[attribute].en) : '';
  const raceLabel = formatRace(race, isEs);

  return (
    <div className="flex flex-col h-full p-3 gap-2 overflow-hidden">
      <div className="flex justify-center">
        <CardArtwork
          visualId={visualId || code}
          alt={displayName}
          className="w-40 aspect-[421/614] shadow-xl ring-1 ring-amber-500/30"
        />
      </div>

      <div className="border-t border-slate-800 pt-2 space-y-1">
        <h3 className="font-bold text-sm text-amber-300 leading-snug">{displayName}</h3>
        {nameChanged && (
          <div className="text-[11px] px-2 py-0.5 rounded bg-cyan-950/90 border border-cyan-400/70 text-cyan-200 font-semibold">
            {isEs ? 'Nombre tratado como:' : 'Treated as:'} {effectiveName}
          </div>
        )}

        <div className="flex flex-wrap gap-1.5 text-[11px] font-semibold">
          {typeLabel && (
            <span
              className={`px-1.5 py-0.5 rounded ${
                typeChanged ? 'bg-cyan-950 border border-cyan-400 text-cyan-200' : 'bg-slate-800 text-slate-200'
              }`}
            >
              {typeLabel}
              {typeChanged ? (isEs ? ' (Mod.)' : ' (Mod)') : ''}
            </span>
          )}
          {attrLabel && (
            <span
              className={`px-1.5 py-0.5 rounded ${
                attrChanged ? 'bg-cyan-950 border border-cyan-400 text-cyan-200' : 'bg-slate-800 text-amber-200'
              }`}
            >
              {attrLabel}
              {attrChanged ? (isEs ? ' (Mod.)' : ' (Mod)') : ''}
            </span>
          )}
          {raceLabel && (
            <span
              className={`px-1.5 py-0.5 rounded ${
                raceChanged ? 'bg-cyan-950 border border-cyan-400 text-cyan-200' : 'bg-slate-800 text-sky-200'
              }`}
            >
              {raceLabel}
              {raceChanged ? (isEs ? ' (Mod.)' : ' (Mod)') : ''}
            </span>
          )}
        </div>

        {(atk !== undefined || level !== undefined) && (
          <div className="flex flex-wrap gap-1.5 text-xs text-slate-300 font-mono">
            {level !== undefined && level > 0 && <span className="bg-slate-800 px-1.5 py-0.5 rounded">★ {level}</span>}
            {atk !== undefined && (
              <span
                className={`px-1.5 py-0.5 rounded ${
                  atkChanged || defChanged
                    ? 'bg-amber-950/80 border border-amber-400/60 text-amber-200'
                    : 'bg-slate-800'
                }`}
              >
                ATK {atk >= 0 ? atk : '?'}
                {def !== undefined ? ` / DEF ${def >= 0 ? def : '?'}` : ''}
              </span>
            )}
          </div>
        )}
      </div>

      <div className="flex-1 overflow-y-auto text-xs text-slate-300 whitespace-pre-line leading-relaxed bg-slate-900/70 rounded-lg p-2.5 border border-slate-800/80">
        {displayDesc}
      </div>
    </div>
  );
}
