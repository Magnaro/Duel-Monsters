import { useEffect, useState } from 'react';
import { Trophy, Sparkles, Gift, Layers } from 'lucide-react';
import type { ChampionStatus, DeckData, PackCardReveal, StarterDeckOption } from '@yugi/shared';
import { api } from '../services/api';
import { CardArtwork } from './CardArtwork';

interface ChampionStarterSelectProps {
  onChosen: (result: { status: ChampionStatus; deck: DeckData; pack: PackCardReveal[] }) => void;
}

export function ChampionStarterSelect({ onChosen }: ChampionStarterSelectProps) {
  const [starters, setStarters] = useState<StarterDeckOption[]>([]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .getChampionStarters()
      .then(({ starters: list }) => {
        setStarters(list);
        if (list.length > 0) {
          setSelectedId(list[0].id);
        }
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : 'No se pudieron cargar los mazos iniciales.');
      })
      .finally(() => setLoading(false));
  }, []);

  const selectedDeck = starters.find((s) => s.id === selectedId) ?? null;

  const handleConfirm = async () => {
    if (!selectedDeck || submitting) return;
    setError(null);
    setSubmitting(true);
    try {
      const res = await api.chooseChampionStarter(selectedDeck.id);
      onChosen(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error al elegir mazo inicial.');
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="max-w-5xl mx-auto p-8 text-center text-sm text-slate-400">
        Cargando mazos iniciales de Camino del Campeón...
      </div>
    );
  }

  return (
    <div className="max-w-6xl mx-auto p-4 sm:p-6 space-y-6">
      {/* Hero Banner */}
      <div className="rounded-3xl bg-gradient-to-r from-amber-950/60 via-slate-900/95 to-indigo-950/60 border border-amber-500/40 p-6 sm:p-8 text-center space-y-2.5 shadow-2xl">
        <div className="inline-flex items-center gap-2 px-3.5 py-1 rounded-full bg-amber-500/15 border border-amber-400/40 text-amber-300 text-xs font-extrabold uppercase tracking-wider">
          <Trophy className="w-4 h-4" />
          <span>Camino del Campeón • Formato GOAT</span>
        </div>
        <h1 className="text-2xl sm:text-4xl font-black bg-gradient-to-r from-amber-200 via-amber-400 to-yellow-500 bg-clip-text text-transparent">
          Elige tu Mazo de Inicio
        </h1>
        <p className="text-xs sm:text-sm text-slate-300 max-w-2xl mx-auto leading-relaxed">
          Comienza tu aventura eligiendo uno de los 4 mazos clásicos iniciales. Recibirás todas sus cartas en tu
          colección, un <strong>Sobre de Bienvenida de 5 cartas</strong> al instante y un sobre nuevo cada día a las{' '}
          <strong>00:00</strong> para mejorar tu mazo.
        </p>
      </div>

      {error && (
        <div className="p-3.5 rounded-2xl bg-red-950/80 border border-red-500/70 text-xs font-semibold text-red-200 text-center">
          {error}
        </div>
      )}

      {starters.length === 0 ? (
        <div className="p-8 rounded-2xl bg-slate-900/85 border border-slate-800 text-center text-sm text-slate-400">
          No se encontraron archivos <code>.ydk</code> en la carpeta <code>decks/StarterDecks</code>.
        </div>
      ) : (
        <>
          {/* 4 Starter Deck Cards Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {starters.map((deck) => {
              const isChosen = deck.id === selectedId;
              return (
                <button
                  key={deck.id}
                  type="button"
                  onClick={() => setSelectedId(deck.id)}
                  className={`text-left rounded-2xl p-4 border-2 transition-all flex flex-col items-center gap-3 cursor-pointer ${
                    isChosen
                      ? 'bg-gradient-to-b from-amber-950/45 to-slate-900/95 border-amber-400 shadow-[0_0_35px_rgba(251,191,36,0.3)] -translate-y-1'
                      : 'bg-slate-900/85 border-slate-800 hover:border-amber-500/45 hover:-translate-y-0.5'
                  }`}
                >
                  <div className="relative w-32 sm:w-36 aspect-[421/614] rounded-xl overflow-hidden shadow-2xl ring-1 ring-amber-400/40">
                    <CardArtwork visualId={deck.coverVisualId} small={false} className="w-full h-full" />
                  </div>

                  <div className="w-full text-center space-y-1">
                    <h3 className="font-extrabold text-sm sm:text-base text-slate-100 truncate">{deck.name}</h3>
                    <div className="inline-flex items-center gap-1 text-[11px] font-mono text-amber-300 bg-slate-950/80 px-2.5 py-0.5 rounded-full border border-slate-800">
                      <Layers className="w-3 h-3" />
                      <span>{deck.mainCount} Cartas</span>
                      {deck.extraCount > 0 ? <span>+ {deck.extraCount} Fusión</span> : null}
                    </div>
                  </div>

                  {/* Mini preview row of signature cards */}
                  <div className="w-full pt-1 border-t border-slate-800/80">
                    <div className="text-[10px] text-slate-400 mb-1.5 text-center font-semibold">Cartas destacadas</div>
                    <div className="grid grid-cols-6 gap-1">
                      {deck.previewCards.slice(0, 6).map((c) => (
                        <div key={c.id} title={c.name} className="aspect-[421/614] rounded overflow-hidden">
                          <CardArtwork visualId={c.visualId} small className="w-full h-full" />
                        </div>
                      ))}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Confirm CTA */}
          {selectedDeck && (
            <div className="rounded-2xl bg-slate-900/90 border border-amber-500/40 p-5 flex flex-col sm:flex-row items-center justify-between gap-4 shadow-xl">
              <div className="space-y-1 text-center sm:text-left">
                <div className="text-xs font-bold text-amber-300 uppercase tracking-wider flex items-center justify-center sm:justify-start gap-1.5">
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>Selección actual: {selectedDeck.name}</span>
                </div>
                <p className="text-xs text-slate-400">
                  Esta elección es permanente para tu cuenta y desbloqueará de inmediato tu Sobre de Bienvenida.
                </p>
              </div>

              <button
                type="button"
                disabled={submitting}
                onClick={handleConfirm}
                className="w-full sm:w-auto px-7 py-3.5 rounded-2xl bg-gradient-to-r from-amber-500 to-yellow-500 hover:from-amber-400 hover:to-yellow-400 text-slate-950 font-black text-sm shadow-[0_0_30px_rgba(251,191,36,0.4)] disabled:opacity-50 flex items-center justify-center gap-2 cursor-pointer transition active:scale-95 whitespace-nowrap"
              >
                <Gift className="w-4 h-4" />
                <span>{submitting ? 'Preparando mazo y sobre...' : `Elegir ${selectedDeck.name} y Abrir Sobre`}</span>
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
