import { Trophy, Swords, Sparkles, Gift, Coins, Layers, Flame, Shield } from 'lucide-react';
import type { ChampionStatus, GameMode } from '@yugi/shared';

interface MainMenuViewProps {
  nickname: string;
  championStatus: ChampionStatus | null;
  activeRoomsCount: number;
  championRoomsCount: number;
  onSelectMode: (mode: GameMode, initialTab?: 'lobby' | 'decks') => void;
}

export function MainMenuView({
  nickname,
  championStatus,
  activeRoomsCount,
  championRoomsCount,
  onSelectMode,
}: MainMenuViewProps) {
  return (
    <div className="min-h-[calc(100vh-56px)] relative overflow-hidden flex flex-col items-center justify-center p-4 sm:p-8 bg-[radial-gradient(ellipse_at_top,_rgba(245,158,11,0.14)_0%,_rgba(15,23,42,0.98)_52%,_#020617_100%)]">
      {/* Subtle decorative arena grid */}
      <div className="pointer-events-none absolute inset-0 opacity-20 bg-[linear-gradient(to_right,#1e293b_1px,transparent_1px),linear-gradient(to_bottom,#1e293b_1px,transparent_1px)] bg-[size:48px_48px]" />

      <div className="relative z-10 w-full max-w-5xl space-y-7">
        {/* Title Banner */}
        <div className="text-center space-y-2">
          <div className="inline-flex items-center gap-2 px-4 py-1 rounded-full bg-amber-500/15 border border-amber-400/40 text-amber-300 text-xs font-extrabold uppercase tracking-widest shadow">
            <Sparkles className="w-3.5 h-3.5" />
            <span>Bienvenido, {nickname}</span>
          </div>
          <h1 className="text-3xl sm:text-5xl font-black tracking-tight bg-gradient-to-r from-amber-100 via-amber-400 to-yellow-500 bg-clip-text text-transparent drop-shadow-[0_4px_24px_rgba(251,191,36,0.28)]">
            ELIGE TU MODO DE DUELO
          </h1>
          <p className="text-xs sm:text-sm text-slate-400 max-w-xl mx-auto">
            Construye tu colección desde cero en <strong className="text-amber-300">Camino del Campeón</strong> o
            compite sin límites en <strong className="text-sky-300">Duelos Libres</strong>.
          </p>
        </div>

        {/* Two Main Game Mode Cards */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {/* CAMINO DEL CAMPEÓN */}
          <div className="group relative rounded-3xl p-6 sm:p-7 bg-gradient-to-b from-amber-950/45 via-slate-900/95 to-slate-950 border-2 border-amber-500/60 hover:border-amber-300 shadow-[0_0_50px_rgba(245,158,11,0.18)] hover:shadow-[0_0_65px_rgba(251,191,36,0.32)] transition-all flex flex-col justify-between gap-5">
            <div className="space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-amber-400 to-yellow-600 text-slate-950 flex items-center justify-center shadow-lg">
                  <Trophy className="w-8 h-8" />
                </div>
                <div className="flex flex-wrap items-center justify-end gap-1.5">
                  <span className="px-2.5 py-1 rounded-full bg-amber-500/20 border border-amber-400/50 text-[11px] font-extrabold text-amber-300">
                    GOAT 2005.04
                  </span>
                  {championStatus?.initialized && (
                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-slate-950 border border-amber-500/50 text-[11px] font-mono font-black text-amber-300">
                      <Coins className="w-3.5 h-3.5 text-amber-400" />
                      {championStatus.duelPoints} PD
                    </span>
                  )}
                </div>
              </div>

              <div>
                <h2 className="text-2xl font-black text-amber-300 tracking-wide">Camino del Campeón</h2>
                <p className="text-xs sm:text-sm text-slate-300 mt-1.5 leading-relaxed">
                  Elige uno de los 4 mazos iniciales, abre sobres de 5 cartas cada día a las 00:00, destruye cartas
                  repetidas para ganar Puntos de Duelo y compite gratis en Matchmaking Bo3 (+1 PD por cada victoria).
                </p>
              </div>

              <div className="grid grid-cols-2 gap-2 text-[11px] text-slate-300">
                <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-slate-950/75 border border-slate-800">
                  <Gift className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span>Sobre diario (00:00)</span>
                </div>
                <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-slate-950/75 border border-slate-800">
                  <Swords className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span>Matchmaking 1 PD</span>
                </div>
                <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-slate-950/75 border border-slate-800">
                  <Flame className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                  <span>Destruir cartas (+1 PD)</span>
                </div>
                <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-slate-950/75 border border-slate-800">
                  <Layers className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                  <span>{championRoomsCount} sala(s) activas</span>
                </div>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => onSelectMode('champion', 'lobby')}
                className="flex-1 py-3.5 px-5 rounded-2xl bg-gradient-to-r from-amber-500 to-yellow-500 hover:from-amber-400 hover:to-yellow-400 text-slate-950 font-black text-sm shadow-xl cursor-pointer transition active:scale-95 flex items-center justify-center gap-2"
              >
                <Trophy className="w-4 h-4" />
                <span>{championStatus?.initialized ? 'Entrar al Modo' : 'Comenzar Aventura'}</span>
              </button>
              {championStatus?.initialized && (
                <button
                  type="button"
                  onClick={() => onSelectMode('champion', 'decks')}
                  className="py-3.5 px-4 rounded-2xl bg-slate-900 hover:bg-slate-800 border border-amber-500/40 text-amber-200 font-bold text-xs cursor-pointer transition flex items-center justify-center gap-1.5"
                >
                  <Layers className="w-4 h-4" />
                  <span>Mi Mazo</span>
                </button>
              )}
            </div>
          </div>

          {/* DUELOS LIBRES */}
          <div className="group relative rounded-3xl p-6 sm:p-7 bg-gradient-to-b from-sky-950/40 via-slate-900/95 to-slate-950 border-2 border-sky-500/45 hover:border-sky-400 shadow-[0_0_45px_rgba(56,189,248,0.14)] hover:shadow-[0_0_65px_rgba(56,189,248,0.28)] transition-all flex flex-col justify-between gap-5">
            <div className="space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-sky-400 to-indigo-600 text-slate-950 flex items-center justify-center shadow-lg">
                  <Swords className="w-8 h-8" />
                </div>
                <span className="px-2.5 py-1 rounded-full bg-sky-500/20 border border-sky-400/50 text-[11px] font-extrabold text-sky-300">
                  TODOS LOS FORMATOS
                </span>
              </div>

              <div>
                <h2 className="text-2xl font-black text-sky-300 tracking-wide">Duelos Libres</h2>
                <p className="text-xs sm:text-sm text-slate-300 mt-1.5 leading-relaxed">
                  Acceso total a todo el catálogo de cartas sin restricciones de colección. Crea salas personalizadas,
                  importa archivos .YDK y juega en GOAT, TCG, OCG, Edison, Speed o Rush Duel.
                </p>
              </div>

              <div className="grid grid-cols-2 gap-2 text-[11px] text-slate-300">
                <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-slate-950/75 border border-slate-800">
                  <Shield className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                  <span>Catálogo completo</span>
                </div>
                <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-slate-950/75 border border-slate-800">
                  <Layers className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                  <span>Importar / Exportar .YDK</span>
                </div>
                <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-slate-950/75 border border-slate-800">
                  <Swords className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span>Single Bo1 & Match Bo3</span>
                </div>
                <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-slate-950/75 border border-slate-800">
                  <Sparkles className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span>{activeRoomsCount} sala(s) activas</span>
                </div>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => onSelectMode('standard', 'lobby')}
                className="flex-1 py-3.5 px-5 rounded-2xl bg-gradient-to-r from-sky-500 to-indigo-500 hover:from-sky-400 hover:to-indigo-400 text-white font-black text-sm shadow-xl cursor-pointer transition active:scale-95 flex items-center justify-center gap-2"
              >
                <Swords className="w-4 h-4" />
                <span>Salas Libres</span>
              </button>
              <button
                type="button"
                onClick={() => onSelectMode('standard', 'decks')}
                className="py-3.5 px-4 rounded-2xl bg-slate-900 hover:bg-slate-800 border border-sky-500/40 text-sky-200 font-bold text-xs cursor-pointer transition flex items-center justify-center gap-1.5"
              >
                <Layers className="w-4 h-4" />
                <span>Constructor</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
