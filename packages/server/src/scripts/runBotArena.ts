import fs from 'node:fs';
import path from 'node:path';
import { PHASE, POS, type DuelBoardState, type DuelPrompt, type FormatId } from '@yugi/shared';
import { cardDatabase } from '../cards/cardDatabase.js';
import { formatRegistry, parseYdkContent } from '../cards/formatRegistry.js';
import { LOGS_DIR, ROOT_DIR } from '../config/paths.js';
import { AuthoritativeDuelInstance } from '../engine/duelInstance.js';
import { BotPlayer } from '../engine/botPlayer.js';
import {
  analyzeDuelLogWithLlmAsync,
  buildAndSaveCompactDuelLog,
  chooseLlmResponse,
  clearLlmPlan,
  consumeLastLlmInvalid,
  getLlmStatsSnapshot,
  isLlmDelegatedPrompt,
  recordAiFallbackTrace,
  recordHeuristicActionCompact,
  recordLlmInvalidResponse,
} from '../engine/llmBotDecider.js';
import { isWindbotAvailable, WindbotController } from '../engine/windbotBridge.js';
import { ocgCore } from '../engine/ocgcoreFfi.js';
import { logError } from '../utils/errorLogger.js';

interface LoadedBotDeck {
  name: string;
  file: string;
  main: number[];
  extra: number[];
}

type ArenaEngineMode = 'windbot' | 'classic' | 'versus' | 'llm-vs-windbot';

function phaseName(phase: number): string {
  switch (phase) {
    case PHASE.DRAW: return 'DRAW';
    case PHASE.STANDBY: return 'STANDBY';
    case PHASE.MAIN1: return 'MAIN1';
    case PHASE.BATTLE_START:
    case PHASE.BATTLE_STEP:
    case PHASE.DAMAGE:
    case PHASE.DAMAGE_CAL:
    case PHASE.BATTLE: return 'BATTLE';
    case PHASE.MAIN2: return 'MAIN2';
    case PHASE.END: return 'END';
    default: return `PHASE_${phase}`;
  }
}

function summarizeBoardForLlm(board: DuelBoardState, seat: 0 | 1): string {
  const self = board.players[seat];
  const opp = board.players[seat === 0 ? 1 : 0];
  const fmtMon = (m: DuelBoardState['players'][0]['mzone'][0]) => {
    if (!m) return null;
    const pos = (m.position & POS.FACEDOWN) !== 0 ? 'FD' : (m.position & POS.DEFENSE) !== 0 ? 'DEF' : 'ATK';
    const name = m.name || (m.code > 0 ? `#${m.code}` : 'Oculto');
    return `${name}[${pos} ${m.atk ?? '?'}/${m.def ?? '?'}]`;
  };
  const fmtSt = (s: DuelBoardState['players'][0]['szone'][0]) => {
    if (!s) return null;
    const fd = (s.position & POS.FACEDOWN) !== 0 ? 'FD' : 'FU';
    return `${s.name || (s.code > 0 ? `#${s.code}` : 'Set')}[${fd}]`;
  };
  const hand = self.hand.map((c) => c.name || `#${c.code}`).join(', ') || '(vacía)';
  const myMon = self.mzone.map(fmtMon).filter(Boolean).join(', ') || '(ninguno)';
  const mySt = self.szone.map(fmtSt).filter(Boolean).join(', ') || '(ninguno)';
  const oppMon = opp.mzone.map(fmtMon).filter(Boolean).join(', ') || '(ninguno)';
  const oppSt = opp.szone.map(fmtSt).filter(Boolean).join(', ') || '(ninguno)';
  return `LP ${self.lp} vs ${opp.lp} | Mano(${self.hand.length}): ${hand} | MiCampo M:[${myMon}] ST:[${mySt}] | Rival M:[${oppMon}] ST:[${oppSt}]`;
}

function summarizePromptForLlm(prompt: DuelPrompt): string {
  switch (prompt.type) {
    case 'idle_cmd': {
      const a = prompt.actions;
      const parts: string[] = [];
      if (a.summon.length) parts.push(`Invocar:[${a.summon.map((c) => c.name || c.code).join(',')}]`);
      if (a.spsummon.length) parts.push(`SpSummon:[${a.spsummon.map((c) => c.name || c.code).join(',')}]`);
      if (a.mset.length) parts.push(`SetM:[${a.mset.map((c) => c.name || c.code).join(',')}]`);
      if (a.sset.length) parts.push(`SetST:[${a.sset.map((c) => c.name || c.code).join(',')}]`);
      if (a.activate.length) parts.push(`Activar:[${a.activate.map((c) => c.name || c.code).join(',')}]`);
      if (a.repos.length) parts.push(`Repos:[${a.repos.map((c) => c.name || c.code).join(',')}]`);
      return parts.join(' ');
    }
    case 'battle_cmd': {
      const a = prompt.actions;
      const atks = a.attack.map((c) => c.name || c.code).join(',');
      const acts = a.activate.map((c) => c.name || c.code).join(',');
      return `Atacantes:[${atks || 'ninguno'}] Activar:[${acts || 'ninguno'}]`;
    }
    case 'select_chain':
      return `Cadena(${prompt.forced ? 'forzada' : 'opcional'}): [${prompt.cards.map((c) => c.name || c.code).join(',')}]`;
    case 'select_card':
    case 'select_tribute':
      return `${prompt.type}(${prompt.min}-${prompt.max}): [${prompt.cards.map((c) => c.name || c.code).join(',')}]`;
    case 'select_sum':
      return `select_sum(${prompt.min}-${prompt.max}): [${prompt.selectableCards.map((c) => c.name || c.code).join(',')}]`;
    case 'select_effectyn':
      return `¿Activar ${prompt.name || prompt.code}?`;
    default:
      return prompt.type;
  }
}

function parseArgs() {
  const args = process.argv.slice(2);
  let format: FormatId = 'goat';
  let duels = 20;
  let maxTurns = 60;
  let engine: ArenaEngineMode = 'windbot';
  let llmLog = false;

  for (const arg of args) {
    if (arg.startsWith('--format=')) format = arg.slice('--format='.length) as FormatId;
    else if (arg.startsWith('--duels=')) duels = Math.max(1, Number(arg.slice('--duels='.length)) || 20);
    else if (arg.startsWith('--max-turns=')) maxTurns = Math.max(10, Number(arg.slice('--max-turns='.length)) || 60);
    else if (arg === '--llm-log') llmLog = true;
    else if (arg.startsWith('--engine=')) {
      const val = arg.slice('--engine='.length);
      if (val === 'windbot' || val === 'classic' || val === 'versus' || val === 'llm-vs-windbot') engine = val;
    }
  }
  if (engine === 'windbot' || engine === 'llm-vs-windbot') llmLog = true;
  return { format, duels, maxTurns, engine, llmLog };
}

function collectYdkFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectYdkFiles(full));
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.ydk')) {
      results.push(full);
    }
  }
  return results;
}

function loadBotDecks(format: FormatId): LoadedBotDeck[] {
  const decksRoot = path.join(ROOT_DIR, 'decks');
  const formatDir = path.join(decksRoot, format);
  const files = collectYdkFiles(fs.existsSync(formatDir) ? formatDir : decksRoot);

  const validDecks: LoadedBotDeck[] = [];
  for (const file of files) {
    const raw = fs.readFileSync(file, 'utf8');
    const parsed = parseYdkContent(raw);
    const validation = formatRegistry.validateAndNormalizeDeck(format, parsed);
    if (!validation.valid) {
      console.warn(`[BotArena] Ignorando ${path.basename(file)} (${format}): ${validation.errors[0]}`);
      logError('bot-deck-validation', validation.errors.join(' | '), { file, format });
      continue;
    }
    validDecks.push({
      name: path.basename(file, '.ydk'),
      file,
      main: validation.normalizedDeck.main,
      extra: validation.normalizedDeck.extra,
    });
  }
  return validDecks;
}

async function main() {
  const { format, duels, maxTurns, engine, llmLog } = parseArgs();
  cardDatabase.init();
  formatRegistry.init();
  ocgCore.init();

  const fmt = formatRegistry.getFormat(format);
  const windbotOk = isWindbotAvailable();
  const effectiveEngine: ArenaEngineMode = engine !== 'classic' && !windbotOk ? 'classic' : engine;
  const runStamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const llmMatchesDir = path.join(LOGS_DIR, 'windbot-matches');
  if (llmLog) {
    fs.mkdirSync(llmMatchesDir, { recursive: true });
  }

  const decks = loadBotDecks(format);
  if (decks.length === 0) {
    console.error(`[BotArena] No se encontraron mazos .ydk válidos en decks/${format}/`);
    process.exit(1);
  }

  console.log(`[BotArena] Mazos cargados (${decks.length}): ${decks.map((d) => d.name).join(', ')}`);
  console.log(
    `[BotArena] Ejecutando ${duels} duelos automáticos (${effectiveEngine.toUpperCase()}) en formato ${format.toUpperCase()}...`
  );

  let completed = 0;
  let errorsCount = 0;
  let turnLimitDraws = 0;
  let totalWindbotDecisions = 0;
  let totalLlmDecisions = 0;
  let totalFallbackDecisions = 0;
  let windbotWinsVersus = 0;
  let classicWinsVersus = 0;
  let llmWinsVersus = 0;
  let windbotWinsAgainstLlm = 0;

  for (let i = 0; i < duels; i++) {
    const d0 = decks[i % decks.length];
    const d1 = decks[(i + 1) % decks.length];
    let duel: AuthoritativeDuelInstance | null = null;
    const windbots: [WindbotController | null, WindbotController | null] = [null, null];

    try {
      duel = new AuthoritativeDuelInstance({
        format,
        firstPlayerSeat: (i % 2) as 0 | 1,
        players: [
          { seat: 0, nickname: `Bot1_${d0.name}`, deck: { main: d0.main, extra: d0.extra } },
          { seat: 1, nickname: `Bot2_${d1.name}`, deck: { main: d1.main, extra: d1.extra } },
        ],
      });

      const bots: [BotPlayer, BotPlayer] = [new BotPlayer(), new BotPlayer()];
      const useWindbotOnSeat: [boolean, boolean] = [
        effectiveEngine === 'windbot' || effectiveEngine === 'versus' || effectiveEngine === 'llm-vs-windbot',
        effectiveEngine === 'windbot' || effectiveEngine === 'llm-vs-windbot',
      ];
      for (const seat of [0, 1] as const) {
        if (!useWindbotOnSeat[seat]) continue;
        const deckCfg = seat === 0 ? d0 : d1;
        const oppCfg = seat === 0 ? d1 : d0;
        duel.enableRawCapture(seat);
        windbots[seat] = new WindbotController({
          engineIndex: duel.getEngineIndexForSeat(seat),
          nickname: `Bot${seat + 1}_${deckCfg.name}`,
          opponentNickname: `Bot${seat === 0 ? 2 : 1}_${oppCfg.name}`,
          deck: { main: deckCfg.main, extra: deckCfg.extra },
          duelFlags: fmt.duelFlags,
          startingLP: fmt.startingLP,
          startingDrawCount: fmt.startingDrawCount,
          drawCountPerTurn: fmt.drawCountPerTurn,
          label: `arena-${i + 1}-s${seat}`,
        });
      }

      duel.advance(['auto', 'auto']);

      let steps = 0;
      const maxSteps = 2000;
      const llmTrace: string[] = [];
      let duelLlmInvalidCount = 0;
      const llmLabel = `arena-llm-${i + 1}`;
      const statsBefore = getLlmStatsSnapshot();

      while (!duel.ended && steps < maxSteps) {
        steps += 1;
        const board = duel.buildBoardViewForViewer(0);
        if (board.turnCount > maxTurns) {
          turnLimitDraws += 1;
          break;
        }

        const prompt = duel.currentPrompt;
        if (!prompt) {
          logError('bot-arena-null-prompt', 'Duel not ended but currentPrompt is null', {
            duelIndex: i + 1,
            turn: board.turnCount,
            phase: board.phase,
          });
          errorsCount += 1;
          break;
        }

        const actorBoard = prompt.player === 0 ? board : duel.buildBoardViewForViewer(prompt.player);
        const stepHeader = llmLog
          ? `[Paso ${steps} | T${actorBoard.turnCount} ${phaseName(actorBoard.phase)} | Bot${prompt.player + 1}] ${summarizeBoardForLlm(actorBoard, prompt.player)} || Opciones: ${summarizePromptForLlm(prompt)}`
          : '';

        let handled = false;
        let llmFailureTag = '';
        if (effectiveEngine === 'llm-vs-windbot' && prompt.player === 0 && actorBoard.turnPlayer === 0) {
          const llmResp = await chooseLlmResponse(prompt, actorBoard, 0, llmLabel);
          if (llmResp) {
            const llmRes = duel.submitResponse(0, llmResp, ['auto', 'auto']);
            if (llmRes.accepted) {
              handled = true;
              totalLlmDecisions += 1;
              if (llmLog) llmTrace.push(`${stepHeader} -> LLM(${JSON.stringify(llmResp)})`);
            } else {
              clearLlmPlan(llmLabel);
              const inv = recordLlmInvalidResponse({
                label: llmLabel,
                turn: actorBoard.turnCount,
                promptType: prompt.type,
                reason: 'ENGINE_REJECTED',
                detail: llmRes.error || 'Respuesta LLM rechazada por ocgcore',
                rawSnippet: JSON.stringify(llmResp),
              });
              consumeLastLlmInvalid(llmLabel);
              duelLlmInvalidCount += 1;
              llmFailureTag = ` [LLM-INVALIDO:${inv.reason} ${inv.detail} raw=${inv.rawSnippet ?? ''}]`;
            }
          } else {
            const inv = consumeLastLlmInvalid(llmLabel);
            if (inv) {
              duelLlmInvalidCount += 1;
              llmFailureTag = ` [LLM-INVALIDO:${inv.reason} ${inv.detail}${inv.rawSnippet ? ` raw=${inv.rawSnippet}` : ''}]`;
            }
          }
        }

        const wb = windbots[prompt.player];
        if (!handled && wb && !wb.disabled) {
          const rawResp = await wb.chooseResponse(duel.createWindbotAccess(prompt.player));
          if (rawResp) {
            const rawRes = duel.submitRawResponse(prompt.player, rawResp, ['auto', 'auto']);
            if (rawRes.accepted) {
              handled = true;
              totalWindbotDecisions += 1;
              recordHeuristicActionCompact({
                label: llmLabel,
                turn: actorBoard.turnCount,
                phase: actorBoard.phase,
                engine: 'WB',
                prompt,
                rawResp,
              });
              if (effectiveEngine === 'llm-vs-windbot' && prompt.player === 0 && actorBoard.turnPlayer === 0) {
                recordAiFallbackTrace({
                  label: llmLabel,
                  turn: actorBoard.turnCount,
                  phase: actorBoard.phase,
                  promptType: prompt.type,
                  engine: 'WindBot',
                  detail: llmFailureTag
                    ? `Fallback tras fallo del LLM:${llmFailureTag}`
                    : isLlmDelegatedPrompt(prompt.type)
                      ? 'Prompt delegado por diseño a WindBot (cadenas/declaraciones).'
                      : 'WindBot resolvió la acción.',
                });
              }
              if (llmLog) llmTrace.push(`${stepHeader}${llmFailureTag} -> WindBot(0x${rawResp.toString('hex')})`);
            }
          }
        }

        if (!handled) {
          if (wb) totalFallbackDecisions += 1;
          const resp = bots[prompt.player].chooseResponse(prompt, actorBoard.turnCount, actorBoard);
          const res = duel.submitResponse(prompt.player, resp, ['auto', 'auto']);
          if (llmLog) llmTrace.push(`${stepHeader}${llmFailureTag} -> Fallback(${JSON.stringify(resp)})`);
          if (!res.accepted) {
            logError('bot-arena-rejected', res.error || 'Rejected response', {
              duelIndex: i + 1,
              turn: board.turnCount,
              promptType: prompt.type,
              resp,
            });
            errorsCount += 1;
            break;
          }
          recordHeuristicActionCompact({
            label: llmLabel,
            turn: actorBoard.turnCount,
            phase: actorBoard.phase,
            engine: 'CL',
            prompt,
            payload: resp,
          });
        }
      }

      if (steps >= maxSteps) {
        logError('bot-arena-infinite-loop', 'Exceeded maxSteps (2000) without duel ending', {
          duelIndex: i + 1,
          d0: d0.name,
          d1: d1.name,
          lastPrompt: duel.currentPrompt?.type,
        });
        errorsCount += 1;
      } else {
        completed += 1;
      }

      if (effectiveEngine === 'versus') {
        if (duel.winnerSeat === 0) windbotWinsVersus += 1;
        else if (duel.winnerSeat === 1) classicWinsVersus += 1;
      } else if (effectiveEngine === 'llm-vs-windbot') {
        if (duel.winnerSeat === 0) llmWinsVersus += 1;
        else if (duel.winnerSeat === 1) windbotWinsAgainstLlm += 1;
      }

      const finalBoard = duel.buildBoardViewForViewer(0);
      const winnerStr =
        duel.winnerSeat === 0
          ? `Bot1 (${d0.name})`
          : duel.winnerSeat === 1
            ? `Bot2 (${d1.name})`
            : 'Empate/Límite';
      console.log(
        `  Duelo #${String(i + 1).padStart(2, '0')}: ${d0.name} vs ${d1.name} -> ${winnerStr} | Turnos: ${finalBoard.turnCount} | LP: ${finalBoard.players[0].lp} - ${finalBoard.players[1].lp} | Pasos: ${steps}`
      );

      const specBoard = duel.buildBoardViewForViewer('spectator');
      const arenaDuelId = `arena_${runStamp}_d${String(i + 1).padStart(2, '0')}`;
      const statsAfter = getLlmStatsSnapshot();
      const duelHttpCalls = statsAfter.llmHttpCalls - statsBefore.llmHttpCalls;
      const duelPlanSteps = statsAfter.llmPlanSteps - statsBefore.llmPlanSteps;
      const compactLog = buildAndSaveCompactDuelLog({
        duelId: arenaDuelId,
        p0Name: 'Bot1',
        p0Deck: d0.name,
        p1Name: 'Bot2',
        p1Deck: d1.name,
        winnerText: winnerStr,
        finalBoard: specBoard,
        llmLabelPrefix: llmLabel,
      });
      analyzeDuelLogWithLlmAsync(arenaDuelId, compactLog);

      if (llmLog) {
        const engineEvents = specBoard.logs.map((l) => `- [${l.id}] ${l.key} ${l.params ? JSON.stringify(l.params) : ''}`);
        const matchTitle =
          effectiveEngine === 'llm-vs-windbot'
            ? `# Duelo LLM vs WindBot #${i + 1} (${format.toUpperCase()})`
            : `# Duelo WindBot vs WindBot #${i + 1} (${format.toUpperCase()})`;
        const llmStatsBullets =
          effectiveEngine === 'llm-vs-windbot'
            ? [
                `- **Llamadas HTTP a LM Studio**: ${duelHttpCalls} | **Acciones encadenadas sin re-llamar**: ${duelPlanSteps} | **Respuestas LLM inválidas**: ${duelLlmInvalidCount}`,
              ]
            : [];
        const md = [
          matchTitle,
          `- **Mazo Bot 1**: ${d0.name}`,
          `- **Mazo Bot 2**: ${d1.name}`,
          `- **Resultado**: ${winnerStr}`,
          `- **Turnos**: ${finalBoard.turnCount} | **LP Final**: ${finalBoard.players[0].lp} - ${finalBoard.players[1].lp} | **Pasos**: ${steps}`,
          ...llmStatsBullets,
          '',
          '## Decisiones paso a paso (para análisis de errores de IA)',
          ...llmTrace,
          '',
          '## Eventos del motor',
          ...engineEvents,
        ].join('\n');
        const outPath = path.join(llmMatchesDir, `match_${runStamp}_duel-${String(i + 1).padStart(2, '0')}.md`);
        fs.writeFileSync(outPath, md, 'utf8');
      }
    } catch (err) {
      errorsCount += 1;
      logError('bot-arena-crash', err, { duelIndex: i + 1, d0: d0.name, d1: d1.name });
      console.error(`  [ERROR] Duelo #${i + 1} falló:`, err instanceof Error ? err.message : err);
    } finally {
      clearLlmPlan(`arena-llm-${i + 1}`);
      windbots[0]?.dispose();
      windbots[1]?.dispose();
      duel?.destroy();
    }
  }

  console.log('\n==========================================');
  console.log(`  Resumen Bot Arena (${format.toUpperCase()} - ${effectiveEngine.toUpperCase()})`);
  console.log(`  Completados: ${completed}/${duels} (Empates por límite turnos: ${turnLimitDraws})`);
  if (effectiveEngine !== 'classic') {
    const finalLlmStats = getLlmStatsSnapshot();
    console.log(
      `  Decisiones LLM: ${totalLlmDecisions} (HTTP: ${finalLlmStats.llmHttpCalls}, Encadenadas: ${finalLlmStats.llmPlanSteps}, Inválidas: ${finalLlmStats.llmInvalid}) | WindBot: ${totalWindbotDecisions} | Fallback clásico: ${totalFallbackDecisions}`
    );
  }
  if (effectiveEngine === 'versus') {
    console.log(`  Marcador WindBot vs Clásico: ${windbotWinsVersus} - ${classicWinsVersus}`);
  } else if (effectiveEngine === 'llm-vs-windbot') {
    console.log(`  Marcador LLM vs WindBot: ${llmWinsVersus} - ${windbotWinsAgainstLlm}`);
  }
  console.log(`  Errores detectados: ${errorsCount} (revisar data/logs/errors.log)`);
  console.log('==========================================');

  if (errorsCount > 0) {
    process.exitCode = 1;
  }
}

void main();
