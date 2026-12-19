using System;
using System.Collections.Generic;
using System.Linq;
using WindBot;
using WindBot.Game;
using WindBot.Game.AI;
using YGOSharp.OCGWrapper.Enums;

namespace WindBot.Game.AI.Decks
{
    /// <summary>
    /// [Yugi Duel Arena] Executor para formatos clasicos (GOAT / Edison / Traditional).
    /// Incorpora heuristicas tacticas especificas de GOAT:
    /// - Encadenar M/T amenazadas por destruccion rival (Scapegoat/Jar/MST/Dust/Waboku...)
    /// - Evitar Ring of Destruction redundante si la cadena ya tiene un barrido masivo
    /// - Priorizar amenazas rivales con efectos de volteo (Tsukuyomi/Book of Moon) sin romper equipos propios
    /// - No atacar boca abajo ni girar a ataque monstruos con < 1000 ATK
    /// - Conservar jefes/win-conditions al descartar (Graceful Charity, etc.)
    /// - Salvar monstruo propio con Book of Moon ante Mirror Force / destruccion en ataque
    /// - Activar defensas de emergencia si un ataque rival es letal
    /// - Reservar boosts de ATK/DEF solo para ganar combates o hacer letal
    /// </summary>
    [Deck("Goat", "AI_Goat", "Goat")]
    public class GoatGenericExecutor : DefaultExecutor
    {
        public class CardId
        {
            // Magicas
            public const int PotOfGreed = 55144522;
            public const int GracefulCharity = 79571449;
            public const int UpstartGoblin = 70368879;
            public const int DelinquentDuo = 44763025;
            public const int HeavyStorm = 19613556;
            public const int HarpiesFeatherDuster = 18144506;
            public const int GiantTrunade = 42703248;
            public const int DarkHole = 53129443;
            public const int Raigeki = 12580477;
            public const int LightningVortex = 69162969;
            public const int HammerShot = 26412047;
            public const int SmashingGround = 97169186;
            public const int Fissure = 66788016;
            public const int TributeToTheDoomed = 79759861;
            public const int MysticalSpaceTyphoon = 5318639;
            public const int BookOfMoon = 14087893;
            public const int Scapegoat = 73915051;
            public const int SnatchSteal = 45986603;
            public const int ChangeOfHeart = 4031928;
            public const int BrainControl = 87910978;
            public const int EnemyController = 98045062;
            public const int CreatureSwap = 31036355;
            public const int NoblemanOfCrossout = 71044499;
            public const int PrematureBurial = 70828912;
            public const int MonsterReborn = 83764718;
            public const int SwordsOfRevealingLight = 72302403;
            public const int ReinforcementOfTheArmy = 32807846;
            public const int Metamorphosis = 46411259;

            // Boost / Equipos
            public const int RushRecklessly = 70046145;
            public const int LimiterRemoval = 23171610;
            public const int Shrink = 55713623;
            public const int UnitedWeStand = 56747793;
            public const int MagePower = 83746708;
            public const int AxeOfDespair = 40619825;
            public const int Reinforcements = 17814387;
            public const int CastleWalls = 44209392;
            public const int InjectionFairyLily = 79575620;

            // Trampas
            public const int CallOfTheHaunted = 97077563;
            public const int CompulsoryEvacuationDevice = 94192409;
            public const int TorrentialTribute = 53582587;
            public const int MirrorForce = 44095762;
            public const int NeedleCeiling = 38411870;
            public const int RingOfDestruction = 83555666;
            public const int SolemnJudgment = 41420027;
            public const int DustTornado = 60082869;
            public const int SakuretsuArmor = 56120475;
            public const int WidespreadRuin = 77754944;
            public const int BottomlessTrapHole = 29401950;
            public const int TrapHole = 4206964;
            public const int MagicCylinder = 62279055;
            public const int Waboku = 12607053;
            public const int ThreateningRoar = 36361633;
            public const int JarOfGreed = 83968380;
            public const int RecklessGreed = 37576645;
            public const int RoyalDecree = 51452091;
            public const int Ceasefire = 36468556;
            public const int RaigekiBreak = 4178474;

            // Monstruos clave GOAT
            public const int BlackLusterSoldier = 72989439;
            public const int ChaosSorcerer = 9596126;
            public const int DarkMagicianOfChaos = 40737112;
            public const int Jinzo = 77585513;
            public const int MobiusTheFrostMonarch = 4929256;
            public const int ZaborgTheThunderMonarch = 51945556;
            public const int AirknightParshath = 18036057;
            public const int BreakerTheMagicalWarrior = 71413901;
            public const int ExiledForce = 74131780;
            public const int TribeInfectingVirus = 33184167;
            public const int Tsukuyomi = 34853266;
            public const int CyberDragon = 70095154;
            public const int ThousandEyesRestrict = 63519819;
            public const int ThunderDragon = 31786629;

            // Monstruos defensivos / Flip
            public const int MagicianOfFaith = 31560081;
            public const int MorphingJar = 33508719;
            public const int CyberJar = 34124316;
            public const int Sangan = 26202165;
            public const int WitchOfTheBlackForest = 78010363;
            public const int SinisterSerpent = 8131171;
            public const int SpiritReaper = 23205979;
            public const int GravekeepersSpy = 24317029;
            public const int NightAssailant = 16226786;
            public const int OldVindictiveMagician = 45141844;
            public const int MaskOfDarkness = 28933734;
            public const int Dekoichi = 87621407;
            public const int ApprenticeMagician = 9156135;
        }

        private static readonly HashSet<int> SpecificCards = new HashSet<int>
        {
            CardId.PotOfGreed, CardId.GracefulCharity, CardId.UpstartGoblin, CardId.DelinquentDuo,
            CardId.HeavyStorm, CardId.HarpiesFeatherDuster, CardId.GiantTrunade,
            CardId.DarkHole, CardId.Raigeki, CardId.LightningVortex, CardId.HammerShot,
            CardId.SmashingGround, CardId.Fissure, CardId.TributeToTheDoomed,
            CardId.MysticalSpaceTyphoon, CardId.BookOfMoon, CardId.Scapegoat,
            CardId.SnatchSteal, CardId.ChangeOfHeart, CardId.BrainControl, CardId.EnemyController,
            CardId.CreatureSwap, CardId.NoblemanOfCrossout, CardId.PrematureBurial,
            CardId.MonsterReborn, CardId.SwordsOfRevealingLight, CardId.ReinforcementOfTheArmy,
            CardId.Metamorphosis,
            CardId.RushRecklessly, CardId.LimiterRemoval, CardId.Shrink,
            CardId.UnitedWeStand, CardId.MagePower, CardId.AxeOfDespair,
            CardId.Reinforcements, CardId.CastleWalls, CardId.InjectionFairyLily,
            CardId.CallOfTheHaunted, CardId.CompulsoryEvacuationDevice, CardId.TorrentialTribute,
            CardId.MirrorForce, CardId.NeedleCeiling, CardId.RingOfDestruction, CardId.SolemnJudgment,
            CardId.DustTornado, CardId.SakuretsuArmor, CardId.WidespreadRuin,
            CardId.BottomlessTrapHole, CardId.TrapHole, CardId.MagicCylinder,
            CardId.Waboku, CardId.ThreateningRoar, CardId.JarOfGreed, CardId.RecklessGreed,
            CardId.RoyalDecree, CardId.Ceasefire, CardId.RaigekiBreak,
            CardId.BlackLusterSoldier, CardId.ChaosSorcerer, CardId.BreakerTheMagicalWarrior,
            CardId.ExiledForce, CardId.TribeInfectingVirus, CardId.Tsukuyomi,
        };

        private static readonly HashSet<int> DefensiveSetMonsters = new HashSet<int>
        {
            CardId.MagicianOfFaith, CardId.MorphingJar, CardId.CyberJar, CardId.Sangan,
            CardId.WitchOfTheBlackForest, CardId.SinisterSerpent, CardId.SpiritReaper,
            CardId.GravekeepersSpy, CardId.NightAssailant, CardId.OldVindictiveMagician,
            CardId.MaskOfDarkness, CardId.Dekoichi, CardId.ApprenticeMagician,
            65026212, // Emissary of the Afterlife
        };

        private static readonly HashSet<int> ExodiaPieceIds = new HashSet<int>
        {
            33396948, // Exodia the Forbidden One
            70903634, // Left Arm of the Forbidden One
            7902349,  // Right Arm of the Forbidden One
            8124921,  // Left Leg of the Forbidden One
            44519536, // Right Leg of the Forbidden One
        };

        private static readonly HashSet<int> ExodiaSearchRecoveryCards = new HashSet<int>
        {
            26202165, // Sangan
            78010363, // Witch of the Black Forest
            65026212, // Emissary of the Afterlife
            36280194, // Backup Soldier
            90928333, // Dark Factory of Mass Production
            74848038, // Monster Reincarnation
            674561,   // Dark Eruption
        };

        private static readonly HashSet<int> BossWinConditionCards = new HashSet<int>
        {
            CardId.BlackLusterSoldier, CardId.ChaosSorcerer, CardId.DarkMagicianOfChaos,
            CardId.Jinzo, CardId.AirknightParshath, CardId.MobiusTheFrostMonarch, CardId.ZaborgTheThunderMonarch,
            CardId.ThousandEyesRestrict,
            CardId.PotOfGreed, CardId.GracefulCharity, CardId.DelinquentDuo,
            CardId.HeavyStorm, CardId.SnatchSteal, CardId.PrematureBurial, CardId.MonsterReborn,
            CardId.MirrorForce, CardId.RingOfDestruction, CardId.TorrentialTribute, CardId.CallOfTheHaunted,
        };

        private static readonly HashSet<int> BackrowWipeIds = new HashSet<int>
        {
            CardId.HeavyStorm, CardId.HarpiesFeatherDuster, CardId.GiantTrunade, CardId.MobiusTheFrostMonarch,
        };

        private static readonly HashSet<int> BoardWipeIds = new HashSet<int>
        {
            CardId.TorrentialTribute, CardId.DarkHole, CardId.Raigeki,
            CardId.MirrorForce, CardId.NeedleCeiling, CardId.LightningVortex,
        };

        private static readonly HashSet<int> SelfBuffCards = new HashSet<int>
        {
            CardId.RushRecklessly, CardId.LimiterRemoval, CardId.Reinforcements, CardId.CastleWalls,
            CardId.UnitedWeStand, CardId.MagePower, CardId.AxeOfDespair,
            65169794, // Black Pendant
            64047146, // Horn of the Unicorn
            99597615, // Malevolent Nuzzler
            61127349, // Big Bang Shot
            32022366, // Gravity Axe - Grarl
            19384334, // Twin Swords of Flashing Light - Tryce
            97687912, // Fairy Meteor Crush
            19159413, // Sword of Deep-Seated
        };

        private ClientCard _lastBotActivatedCard;
        private bool _pendingFriendlyBuff;

        public GoatGenericExecutor(GameAI ai, Duel duel)
            : base(ai, duel)
        {
            // --- Robo y limpieza ---
            AddExecutor(ExecutorType.Activate, CardId.PotOfGreed);
            AddExecutor(ExecutorType.Activate, CardId.GracefulCharity);
            AddExecutor(ExecutorType.Activate, CardId.UpstartGoblin);
            AddExecutor(ExecutorType.Activate, CardId.ReinforcementOfTheArmy);
            AddExecutor(ExecutorType.Activate, CardId.DelinquentDuo, DelinquentDuo);
            AddExecutor(ExecutorType.Activate, CardId.HeavyStorm, DefaultHeavyStorm);
            AddExecutor(ExecutorType.Activate, CardId.HarpiesFeatherDuster, DefaultHarpiesFeatherDusterFirst);
            AddExecutor(ExecutorType.Activate, CardId.GiantTrunade, DefaultHarpiesFeatherDusterFirst);
            AddExecutor(ExecutorType.Activate, CardId.DarkHole, DefaultDarkHole);
            AddExecutor(ExecutorType.Activate, CardId.Raigeki, DefaultRaigeki);
            AddExecutor(ExecutorType.Activate, CardId.LightningVortex, LightningVortex);
            AddExecutor(ExecutorType.Activate, CardId.SmashingGround, DefaultSmashingGround);
            AddExecutor(ExecutorType.Activate, CardId.Fissure, DefaultSmashingGround);
            AddExecutor(ExecutorType.Activate, CardId.HammerShot, DefaultHammerShot);
            AddExecutor(ExecutorType.Activate, CardId.TributeToTheDoomed, TributeToTheDoomed);
            AddExecutor(ExecutorType.Activate, CardId.MysticalSpaceTyphoon, MysticalSpaceTyphoonOrDust);

            // --- Control y salvataje rapido ---
            AddExecutor(ExecutorType.Activate, CardId.SnatchSteal, StealEnemyMonster);
            AddExecutor(ExecutorType.Activate, CardId.ChangeOfHeart, StealEnemyMonster);
            AddExecutor(ExecutorType.Activate, CardId.BrainControl, BrainControl);
            AddExecutor(ExecutorType.Activate, CardId.EnemyController, EnemyController);
            AddExecutor(ExecutorType.Activate, CardId.CreatureSwap, CreatureSwap);
            AddExecutor(ExecutorType.Activate, CardId.NoblemanOfCrossout, NoblemanOfCrossout);
            AddExecutor(ExecutorType.Activate, CardId.SwordsOfRevealingLight, SwordsOfRevealingLight);
            AddExecutor(ExecutorType.Activate, CardId.BookOfMoon, BookOfMoonCheck);
            AddExecutor(ExecutorType.Activate, CardId.CompulsoryEvacuationDevice, CompulsoryCheck);
            AddExecutor(ExecutorType.Activate, CardId.Metamorphosis, Metamorphosis);

            // --- Boost ATK/DEF solo para ganar combates ---
            AddExecutor(ExecutorType.Activate, CardId.RushRecklessly, CombatStatBoostTrap);
            AddExecutor(ExecutorType.Activate, CardId.LimiterRemoval, CombatStatBoostTrap);
            AddExecutor(ExecutorType.Activate, CardId.Shrink, CombatStatBoostTrap);
            AddExecutor(ExecutorType.Activate, CardId.Reinforcements, CombatStatBoostTrap);
            AddExecutor(ExecutorType.Activate, CardId.CastleWalls, CombatStatBoostTrap);
            AddExecutor(ExecutorType.Activate, CardId.InjectionFairyLily, InjectionFairyLilyCheck);
            AddExecutor(ExecutorType.Activate, CardId.UnitedWeStand, CombatEquipSpell);
            AddExecutor(ExecutorType.Activate, CardId.MagePower, CombatEquipSpell);
            AddExecutor(ExecutorType.Activate, CardId.AxeOfDespair, CombatEquipSpell);

            // --- Reanimacion ---
            AddExecutor(ExecutorType.Activate, CardId.MonsterReborn, Reanimate);
            AddExecutor(ExecutorType.Activate, CardId.PrematureBurial, Reanimate);
            AddExecutor(ExecutorType.Activate, CardId.CallOfTheHaunted, CallOfTheHauntedCheck);

            // --- Trampas ---
            AddExecutor(ExecutorType.Activate, CardId.Scapegoat, ScapegoatCheck);
            AddExecutor(ExecutorType.Activate, CardId.SolemnJudgment, DefaultSolemnJudgment);
            AddExecutor(ExecutorType.Activate, CardId.DustTornado, MysticalSpaceTyphoonOrDust);
            AddExecutor(ExecutorType.Activate, CardId.TorrentialTribute, DefaultTorrentialTribute);
            AddExecutor(ExecutorType.Activate, CardId.MirrorForce, BattleTrapOrLethal);
            AddExecutor(ExecutorType.Activate, CardId.NeedleCeiling, DefaultTrap);
            AddExecutor(ExecutorType.Activate, CardId.SakuretsuArmor, BattleTrapOrLethal);
            AddExecutor(ExecutorType.Activate, CardId.WidespreadRuin, BattleTrapOrLethal);
            AddExecutor(ExecutorType.Activate, CardId.MagicCylinder, BattleTrapOrLethal);
            AddExecutor(ExecutorType.Activate, CardId.BottomlessTrapHole, DefaultTrap);
            AddExecutor(ExecutorType.Activate, CardId.TrapHole, DefaultTrap);
            AddExecutor(ExecutorType.Activate, CardId.RingOfDestruction, RingOfDestruction);
            AddExecutor(ExecutorType.Activate, CardId.Waboku, DefensiveBattleTrap);
            AddExecutor(ExecutorType.Activate, CardId.ThreateningRoar, DefensiveBattleTrap);
            AddExecutor(ExecutorType.Activate, CardId.JarOfGreed, EndPhaseOrThreatenedTrap);
            AddExecutor(ExecutorType.Activate, CardId.RecklessGreed, EndPhaseOrThreatenedTrap);
            AddExecutor(ExecutorType.Activate, CardId.RoyalDecree, RoyalDecree);
            AddExecutor(ExecutorType.Activate, CardId.Ceasefire, Ceasefire);
            AddExecutor(ExecutorType.Activate, CardId.RaigekiBreak, RaigekiBreak);
            AddExecutor(ExecutorType.Activate, 58272005, SoulDemolitionCheck); // Soul Demolition
            AddExecutor(ExecutorType.Activate, 27174286, ReturnFromDDCheck);   // Return from the Different Dimension
            AddExecutor(ExecutorType.Activate, 23557835, DimensionFusionCheck); // Dimension Fusion
            AddExecutor(ExecutorType.Activate, 31786629, ThunderDragonCheck);   // Thunder Dragon
            AddExecutor(ExecutorType.Activate, 72892473, CardDestructionCheck); // Card Destruction
            AddExecutor(ExecutorType.Activate, 36280194, ExodiaRecoveryTrapCheck); // Backup Soldier
            AddExecutor(ExecutorType.Activate, 90928333, ExodiaRecoverySpellCheck); // Dark Factory of Mass Production
            AddExecutor(ExecutorType.Activate, 74848038, ExodiaRecoverySpellCheck); // Monster Reincarnation
            AddExecutor(ExecutorType.Activate, 674561, ExodiaRecoverySpellCheck);   // Dark Eruption

            // --- Monstruos clave ---
            AddExecutor(ExecutorType.SpSummon, CardId.BlackLusterSoldier);
            AddExecutor(ExecutorType.SpSummon, CardId.ChaosSorcerer);
            AddExecutor(ExecutorType.SpSummon, CardId.CyberDragon);
            AddExecutor(ExecutorType.Activate, CardId.BlackLusterSoldier, ChaosBanishEffect);
            AddExecutor(ExecutorType.Activate, CardId.ChaosSorcerer, ChaosBanishEffect);
            AddExecutor(ExecutorType.Activate, CardId.BreakerTheMagicalWarrior, BreakerEffect);
            AddExecutor(ExecutorType.Activate, CardId.ExiledForce, ExiledForceEffect);
            AddExecutor(ExecutorType.Activate, CardId.TribeInfectingVirus, TribeInfectingVirusEffect);
            AddExecutor(ExecutorType.Activate, CardId.Tsukuyomi, TsukuyomiEffect);

            // --- Colocacion defensiva / general ---
            AddExecutor(ExecutorType.MonsterSet, ShouldSetMonster);
            AddExecutor(ExecutorType.SpSummon, GenericSpSummon);
            AddExecutor(ExecutorType.Activate, GenericActivate);
            AddExecutor(ExecutorType.SummonOrSet, GoatMonsterSummonOrSet);
            AddExecutor(ExecutorType.Repos, GoatMonsterRepos);
            AddExecutor(ExecutorType.SpellSet, DefaultSpellSet);
        }

        // -------------------------------------------------------------------------
        // Helpers tacticos
        // -------------------------------------------------------------------------

        private int Canonical(ClientCard c) => c == null ? 0 : (c.Alias != 0 ? c.Alias : c.Id);

        private bool IsSpecific()
        {
            return Card != null && SpecificCards.Contains(Canonical(Card));
        }

        private bool IsEquippedByOwnCard(ClientCard m)
        {
            if (m == null) return false;
            return m.EquipCards.Any(eq => eq != null && eq.Controller == 0)
                || m.OwnTargets.Any(t => t != null && t.Controller == 0 && (t.IsSpell() || t.IsTrap()));
        }

        private bool IsSelfBackrowThreatenedByChain()
        {
            if (Card != null && Util.IsChainTargetOnly(Card))
                return true;
            if (Duel.LastChainPlayer != 1)
                return false;
            return Duel.CurrentChain.Any(c => c != null && c.Controller == 1 && BackrowWipeIds.Contains(Canonical(c)));
        }

        private bool HasBoardWipeInCurrentChain()
        {
            return Duel.CurrentChain.Any(c => c != null && BoardWipeIds.Contains(Canonical(c)));
        }

        private bool IsEnemyAttackPositionWipeInChain()
        {
            return Duel.CurrentChain.Any(c =>
                c != null && c.Controller == 1 && (Canonical(c) == CardId.MirrorForce || Canonical(c) == CardId.WidespreadRuin));
        }

        private bool IsLethalEnemyAttackIncoming()
        {
            if (Duel.Player != 1) return false;
            if (Duel.Phase != DuelPhase.Battle && Duel.Phase != DuelPhase.BattleStart && Duel.Phase != DuelPhase.Damage)
                return false;
            ClientCard attacker = Enemy.BattlingMonster;
            if (attacker == null) return false;
            if (Bot.BattlingMonster == null)
                return attacker.Attack >= Bot.LifePoints;
            if (Bot.BattlingMonster.IsAttack())
                return attacker.Attack - Bot.BattlingMonster.Attack >= Bot.LifePoints;
            return false;
        }

        // -------------------------------------------------------------------------
        // Reglas de combate y posicion
        // -------------------------------------------------------------------------

        public override bool OnPreBattleBetween(ClientCard attacker, ClientCard defender)
        {
            // Regla: No atacar monstruos en defensa boca abajo con < 1000 ATK
            if (attacker != null && attacker.Attack < 1000 && defender != null && defender.IsFacedown())
                return false;
            return base.OnPreBattleBetween(attacker, defender);
        }

        private bool GoatMonsterRepos()
        {
            if (Card == null) return false;
            // No girar a ataque un monstruo con < 1000 ATK si el rival tiene monstruos boca abajo o mas fuertes
            if (Card.IsDefense() && Card.Attack < 1000)
            {
                if (Enemy.GetMonsters().Any(m => m.IsFacedown() || (m.IsFaceup() && m.GetDefensePower() >= Card.Attack)))
                    return false;
            }
            return DefaultMonsterRepos();
        }

        private bool IsExodiaPiece(ClientCard c) => c != null && ExodiaPieceIds.Contains(Canonical(c));

        private bool HasExodiaInKnownZones()
        {
            return Bot.Hand.Any(IsExodiaPiece)
                || Bot.Graveyard.Any(IsExodiaPiece)
                || Bot.Banished.Any(IsExodiaPiece)
                || Bot.GetMonsters().Any(IsExodiaPiece);
        }

        private int ExodiaSearchPriority(ClientCard c)
        {
            if (c == null) return 0;
            int id = Canonical(c);
            if (ExodiaPieceIds.Contains(id))
            {
                bool alreadyInHand = Bot.Hand.Any(h => Canonical(h) == id);
                return alreadyInHand ? 8000 : 12000; // Priorizar siempre piezas FALTANTES en mano
            }
            if (HasExodiaInKnownZones())
            {
                if (id == CardId.Sangan || id == CardId.WitchOfTheBlackForest || id == 65026212) return 7000;
                if (id == CardId.PotOfGreed || id == CardId.GracefulCharity) return 6500;
            }
            return c.Attack + (c.HasType(CardType.Effect) ? 400 : 0);
        }

        private bool CardDestructionCheck()
        {
            // Nunca descartar piezas de Exodia con Card Destruction
            if (Bot.Hand.Any(IsExodiaPiece))
                return false;
            return true;
        }

        private bool ExodiaRecoveryTrapCheck()
        {
            if (IsTrapNegatedOnField()) return false;
            // Backup Soldier: activar inmediatamente si hay piezas de Exodia en el Cementerio
            int exodiaInGy = Bot.Graveyard.Count(IsExodiaPiece);
            if (exodiaInGy > 0) return true;
            return IsSelfBackrowThreatenedByChain() || (Duel.Player == 1 && Duel.Phase == DuelPhase.End);
        }

        private bool ExodiaRecoverySpellCheck()
        {
            return Bot.Graveyard.Any(IsExodiaPiece);
        }

        private bool ShouldSetMonster()
        {
            if (Card == null || Card.Level > 4) return false;
            int id = Canonical(Card);
            // Nunca colocar boca abajo una pieza de Exodia en el campo (se destruye o destierra y perdemos la win condition)
            if (ExodiaPieceIds.Contains(id))
                return false;
            if (DefensiveSetMonsters.Contains(id) || Card.HasType(CardType.Flip))
                return true;
            if (Card.Attack <= 1000 && Card.Defense >= 800)
                return true;
            return false;
        }

        private bool GoatMonsterSummonOrSet()
        {
            if (Card == null) return false;
            // Nunca invocar ni colocar una pieza de Exodia como monstruo normal
            if (ExodiaPieceIds.Contains(Canonical(Card)))
                return false;
            // Nunca sacrificar un monstruo propio mas fuerte para invocar por tributo uno mas debil (ej. DMoC 2800 por Shapesnatch 1200)
            if (Card.Level >= 5 && Canonical(Card) != 51630558) // Fusilier Dragon
            {
                int req = Card.Level >= 7 ? 2 : 1;
                IList<ClientCard> own = Bot.GetMonsters().OrderBy(m => m.Attack).ToList();
                if (own.Count >= req)
                {
                    int maxSacAtk = own.Take(req).Max(m => m.Attack);
                    if (Card.Attack < maxSacAtk)
                        return false;
                    if (Card.Attack == maxSacAtk && !Card.HasType(CardType.Effect))
                        return false;
                }
            }
            return DefaultMonsterSummon();
        }

        private bool SoulDemolitionCheck()
        {
            if (IsTrapNegatedOnField()) return false;
            // Evitar el bucle de quemarse 500 LP repetidamente en Battle/End Phase:
            // solo activar 1 vez en respuesta a una carta rival que interactue con el Cementerio y con LP seguros
            if (Bot.LifePoints <= 3000) return false;
            if (Duel.CurrentChain.Any(c => c != null && Canonical(c) == 58272005)) return false;
            if (Duel.LastChainPlayer != 1) return false;
            ClientCard last = Util.GetLastChainCard();
            if (last == null) return false;
            int lc = Canonical(last);
            return lc == CardId.PrematureBurial || lc == CardId.CallOfTheHaunted || lc == CardId.MonsterReborn || lc == 54704216 /* Book of Life */;
        }

        private bool ReturnFromDDCheck()
        {
            if (IsTrapNegatedOnField()) return false;
            if (Bot.Banished.Count(c => c != null && c.IsMonster()) == 0) return false;
            if (Duel.Player == 0 && (Duel.Phase == DuelPhase.Main2 || Duel.Phase == DuelPhase.End))
                return false;
            return Duel.Player == 0 && Duel.Phase == DuelPhase.Main1 || IsLethalEnemyAttackIncoming();
        }

        private bool DimensionFusionCheck()
        {
            if (Bot.LifePoints <= 2000) return false;
            int myBan = Bot.Banished.Count(c => c != null && c.IsMonster());
            int oppBan = Enemy.Banished.Count(c => c != null && c.IsMonster());
            if (myBan == 0 || myBan < oppBan) return false;
            if (Duel.Phase == DuelPhase.Main2 && oppBan > 0) return false;
            return true;
        }

        private bool ThunderDragonCheck()
        {
            // No descartar las copias buscadas de Thunder Dragon cuando ya no quedan copias en el Deck
            int inGyOrBan = Bot.Graveyard.Count(c => Canonical(c) == 31786629) + Bot.Banished.Count(c => Canonical(c) == 31786629);
            int inHand = Bot.Hand.Count(c => Canonical(c) == 31786629);
            if (inGyOrBan >= 1 && inGyOrBan + inHand >= 3)
                return false;
            return true;
        }

        public override bool OnPreActivate(ClientCard card)
        {
            if (card != null && card.Controller == 0)
                _lastBotActivatedCard = card;
            return base.OnPreActivate(card);
        }

        private bool GenericActivate()
        {
            if (IsSpecific() || Card == null)
                return false;
            if (Card.HasType(CardType.Equip))
            {
                IList<ClientCard> ownFaceup = Bot.GetMonsters().Where(m => m.IsFaceup()).OrderByDescending(m => m.Attack).ToList();
                if (ownFaceup.Count == 0 || Duel.Player != 0)
                    return false;
                _pendingFriendlyBuff = true;
                AI.SelectCard(ownFaceup);
                return true;
            }
            if (Card.IsTrap())
            {
                if (IsTrapNegatedOnField())
                    return false;
                if (IsLethalEnemyAttackIncoming() || IsSelfBackrowThreatenedByChain())
                    return true;
                return DefaultTrap();
            }
            return DefaultDontChainMyself();
        }

        private bool GenericSpSummon()
        {
            return !IsSpecific();
        }

        // -------------------------------------------------------------------------
        // Activaciones especificas
        // -------------------------------------------------------------------------

        private bool ScapegoatCheck()
        {
            // Encadenar ante destruccion de backrow o ataque letal aunque estemos en otra situacion
            if ((IsSelfBackrowThreatenedByChain() || IsLethalEnemyAttackIncoming()) && Bot.GetMonsters().Count <= 1)
                return true;
            return DefaultScapegoat();
        }

        private bool MysticalSpaceTyphoonOrDust()
        {
            if (IsSelfBackrowThreatenedByChain())
            {
                ClientCard target = Enemy.GetSpells().FirstOrDefault();
                if (target != null)
                {
                    AI.SelectCard(target);
                    return true;
                }
            }
            return DefaultMysticalSpaceTyphoon();
        }

        private bool BookOfMoonCheck()
        {
            // 1. Si el rival activo Mirror Force y tenemos un monstruo valioso en ataque (no equipado con carta propia), salvarlo en defensa boca abajo
            if (IsEnemyAttackPositionWipeInChain())
            {
                ClientCard saveMe = Bot.GetMonsters()
                    .Where(m => m.IsFaceup() && m.IsAttack() && !IsEquippedByOwnCard(m))
                    .OrderByDescending(m => m.Attack)
                    .FirstOrDefault();
                if (saveMe != null)
                {
                    AI.SelectCard(saveMe);
                    return true;
                }
            }

            // 2. Emergencia letal en Battle Phase rival: voltear al atacante enemigo
            if (IsLethalEnemyAttackIncoming() && Enemy.BattlingMonster != null && !IsEquippedByOwnCard(Enemy.BattlingMonster))
            {
                AI.SelectCard(Enemy.BattlingMonster);
                return true;
            }

            // 3. Si va a ser destruida en backrow, usarla sobre una amenaza rival no equipada con carta propia
            if (IsSelfBackrowThreatenedByChain())
            {
                ClientCard enemyThreat = Enemy.GetMonsters()
                    .Where(m => m.IsFaceup() && !IsEquippedByOwnCard(m))
                    .OrderByDescending(m => m.Attack)
                    .FirstOrDefault();
                if (enemyThreat != null)
                {
                    AI.SelectCard(enemyThreat);
                    return true;
                }
            }

            // 4. Uso normal evitando voltear monstruos con equipo propio
            if (DefaultBookOfMoon())
            {
                ClientCard chosen = Util.GetBestEnemyMonster(true, true);
                if (chosen != null && IsEquippedByOwnCard(chosen))
                    return false;
                return true;
            }
            return false;
        }

        private bool CompulsoryCheck()
        {
            if (IsLethalEnemyAttackIncoming() && Enemy.BattlingMonster != null)
            {
                AI.SelectCard(Enemy.BattlingMonster);
                return true;
            }
            if (IsSelfBackrowThreatenedByChain())
            {
                ClientCard target = Enemy.GetMonsters().OrderByDescending(m => m.Attack).FirstOrDefault();
                if (target != null)
                {
                    AI.SelectCard(target);
                    return true;
                }
            }
            return DefaultCompulsoryEvacuationDevice();
        }

        private bool CallOfTheHauntedCheck()
        {
            if (IsSelfBackrowThreatenedByChain() && Bot.GetMonsters().Count < 5)
            {
                ClientCard target = Bot.Graveyard
                    .Where(c => c.IsMonster())
                    .OrderByDescending(c => c.Attack)
                    .FirstOrDefault();
                if (target != null)
                {
                    AI.SelectCard(target);
                    return true;
                }
            }
            return DefaultCallOfTheHaunted();
        }

        private bool RingOfDestruction()
        {
            ClientCard target = Enemy.GetMonsters().Where(m => m.IsFaceup()).OrderByDescending(m => m.Attack).FirstOrDefault();
            if (target == null) return false;

            // Regla: No encadenar Ring si ya hay destruccion masiva en la misma cadena (salvo que mate al rival ya mismo y nosotros sobrevivamos)
            bool lethalForEnemy = Enemy.LifePoints <= target.Attack && Bot.LifePoints > target.Attack;
            if (HasBoardWipeInCurrentChain() && !lethalForEnemy)
                return false;

            if (Bot.LifePoints <= target.Attack && Enemy.LifePoints > target.Attack)
                return false;

            if (IsLethalEnemyAttackIncoming() && Enemy.BattlingMonster != null && Bot.LifePoints > Enemy.BattlingMonster.Attack)
            {
                AI.SelectCard(Enemy.BattlingMonster);
                return true;
            }

            if (Duel.Player == 0 && Duel.LastChainPlayer == -1 && Enemy.LifePoints > target.Attack)
                return false;

            AI.SelectCard(target);
            return true;
        }

        private bool IsTrapNegatedOnField()
        {
            bool HasNegator(IList<ClientCard> cards)
            {
                if (cards == null) return false;
                foreach (ClientCard c in cards)
                {
                    if (c == null || c.IsFacedown() || c.IsDisabled())
                        continue;
                    int canon = Canonical(c);
                    if (canon == CardId.Jinzo || canon == CardId.RoyalDecree || canon == 59616123 || canon == 3280747)
                    {
                        if (Duel.CurrentChain.Contains(c))
                            continue;
                        return true;
                    }
                }
                return false;
            }
            return HasNegator(Bot.GetMonsters())
                || HasNegator(Enemy.GetMonsters())
                || HasNegator(Bot.GetSpells())
                || HasNegator(Enemy.GetSpells());
        }

        private bool BattleTrapOrLethal()
        {
            if (Card.IsTrap() && IsTrapNegatedOnField())
                return false;
            if (IsLethalEnemyAttackIncoming())
                return true;
            return DefaultTrap();
        }

        private bool DefensiveBattleTrap()
        {
            if (Card.IsTrap() && IsTrapNegatedOnField())
                return false;
            if (IsLethalEnemyAttackIncoming() || IsSelfBackrowThreatenedByChain())
                return true;
            return Duel.Player == 1 && (Duel.Phase == DuelPhase.BattleStart || Duel.Phase == DuelPhase.Battle || Enemy.BattlingMonster != null);
        }

        private bool EndPhaseOrThreatenedTrap()
        {
            if (Card.IsTrap() && IsTrapNegatedOnField())
                return false;
            return IsSelfBackrowThreatenedByChain()
                || Duel.LastChainPlayer == 1
                || (Duel.Player == 1 && Duel.Phase == DuelPhase.End);
        }

        private bool CombatStatBoostTrap()
        {
            if (Card.IsTrap() && IsTrapNegatedOnField())
                return false;
            if (Bot.BattlingMonster == null || Enemy.BattlingMonster == null)
                return false;
            int myAtk = Bot.BattlingMonster.Attack;
            int enemyStat = Enemy.BattlingMonster.GetDefensePower();
            bool shouldUse = myAtk <= enemyStat || ((myAtk - enemyStat) < Enemy.LifePoints && (myAtk * 2 - enemyStat) >= Enemy.LifePoints);
            if (!shouldUse)
                return false;

            if (Canonical(Card) == CardId.Shrink)
                AI.SelectCard(Enemy.BattlingMonster);
            else
            {
                _pendingFriendlyBuff = true;
                AI.SelectCard(Bot.BattlingMonster);
            }
            return true;
        }

        private bool InjectionFairyLilyCheck()
        {
            if (Bot.LifePoints <= 2000 || Bot.BattlingMonster == null)
                return false;
            if (Enemy.BattlingMonster == null)
                return Enemy.LifePoints <= Bot.BattlingMonster.Attack + 3000;
            return Bot.BattlingMonster.Attack <= Enemy.BattlingMonster.GetDefensePower();
        }

        private bool CombatEquipSpell()
        {
            IList<ClientCard> ownFaceup = Bot.GetMonsters().Where(m => m.IsFaceup()).OrderByDescending(m => m.Attack).ToList();
            if (ownFaceup.Count == 0) return false;
            if (Duel.Player != 0) return false;
            bool needBoost = Enemy.GetMonsters().Any(m => m.IsFaceup() && m.GetDefensePower() >= ownFaceup[0].Attack);
            if (!needBoost && Enemy.GetMonsters().Count > 0) return false;
            _pendingFriendlyBuff = true;
            AI.SelectCard(ownFaceup);
            return true;
        }

        private bool DelinquentDuo() => Bot.LifePoints > 2000 && Bot.Hand.Count >= 3 && Enemy.Hand.Count >= 2;
        private bool LightningVortex() => Bot.Hand.Count >= 2 && Enemy.GetMonsters().Count(m => m.IsFaceup()) >= 2;

        private bool TributeToTheDoomed()
        {
            if (Bot.Hand.Count < 2) return false;
            ClientCard target = Util.GetBestEnemyMonster(true, false);
            if (target == null) return false;
            AI.SelectCard(target);
            return true;
        }

        private bool StealEnemyMonster()
        {
            ClientCard target = Enemy.GetMonsters()
                .Where(m => m.IsFaceup())
                .OrderByDescending(m => m.Attack)
                .FirstOrDefault();
            if (target == null || target.Attack < 1400) return false;
            AI.SelectCard(target);
            return true;
        }

        private bool BrainControl() => Bot.LifePoints > 1200 && StealEnemyMonster();

        private bool EnemyController()
        {
            if (IsLethalEnemyAttackIncoming() && Enemy.BattlingMonster != null)
            {
                AI.SelectCard(Enemy.BattlingMonster);
                return true;
            }
            if (Duel.Player == 1 && Duel.Phase == DuelPhase.BattleStart && Enemy.BattlingMonster != null)
            {
                AI.SelectCard(Enemy.BattlingMonster);
                return true;
            }
            return DefaultBookOfMoon();
        }

        private bool CreatureSwap()
        {
            ClientCard give = Bot.GetMonsters().OrderBy(m => m.Attack).FirstOrDefault();
            ClientCard take = Enemy.GetMonsters().Where(m => m.IsFaceup()).OrderByDescending(m => m.Attack).FirstOrDefault();
            if (give == null || take == null) return false;
            return take.Attack - give.Attack >= 700;
        }

        private bool NoblemanOfCrossout()
        {
            ClientCard target = Enemy.GetMonsters().FirstOrDefault(m => m.IsFacedown());
            if (target == null) return false;
            AI.SelectCard(target);
            return true;
        }

        private bool SwordsOfRevealingLight()
        {
            if (Enemy.GetMonsters().Any(m => m.IsFacedown())) return true;
            return Util.IsOneEnemyBetter(true);
        }

        private bool Metamorphosis()
        {
            return Bot.GetMonsters().Any(m => m.Level == 1 || m.Level == 4 || m.Level == 5 || m.Level == 6) && Bot.ExtraDeck.Count > 0;
        }

        private bool Reanimate()
        {
            if (Canonical(Card) == CardId.PrematureBurial && Bot.LifePoints <= 1000)
                return false;
            return Bot.GetMonsters().Count < 5 && (Bot.Graveyard.Any(c => c.IsMonster()) || Enemy.Graveyard.Any(c => c.IsMonster()));
        }

        private bool RoyalDecree()
        {
            return Duel.LastChainPlayer == 1 && Util.GetLastChainCard()?.IsTrap() == true;
        }

        private bool Ceasefire()
        {
            int count = Bot.GetMonsters().Count(m => m.IsFaceup() && m.HasType(CardType.Effect))
                      + Enemy.GetMonsters().Count(m => m.IsFaceup() && m.HasType(CardType.Effect));
            int facedowns = Enemy.GetMonsters().Count(m => m.IsFacedown());
            return facedowns > 0 || (count * 500 >= Enemy.LifePoints) || (Duel.Player == 1 && count >= 2);
        }

        private bool RaigekiBreak()
        {
            if (Bot.Hand.Count == 0) return false;
            if (Duel.Player == 0 && Duel.LastChainPlayer == -1 && !IsSelfBackrowThreatenedByChain()) return false;
            ClientCard target = Util.GetBestEnemyCard(false, true);
            if (target == null) return false;
            AI.SelectCard(target);
            return true;
        }

        private bool ChaosBanishEffect()
        {
            ClientCard target = Util.GetBestEnemyMonster(true, true);
            if (target == null) return false;
            AI.SelectCard(target);
            return true;
        }

        private bool BreakerEffect()
        {
            ClientCard st = Enemy.GetSpells().FirstOrDefault();
            if (st == null) return false;
            AI.SelectCard(st);
            return true;
        }

        private bool ExiledForceEffect()
        {
            ClientCard target = Enemy.GetMonsters().OrderByDescending(m => m.Attack).FirstOrDefault();
            if (target == null) return false;
            if (target.IsFaceup() && target.Attack < 1000 && Bot.GetMonsters().Count == 1) return false;
            AI.SelectCard(target);
            return true;
        }

        private bool TribeInfectingVirusEffect()
        {
            return Bot.Hand.Count > 0 && Enemy.GetMonsters().Any(m => m.IsFaceup());
        }

        private bool TsukuyomiEffect()
        {
            // Regla: Priorizar un monstruo rival (que no este equipado con carta propia de control) para neutralizar amenaza o matarlo en batalla
            int maxMyAtk = Math.Max(1100, Bot.GetMonsters().Where(m => m.IsFaceup()).Select(m => m.Attack).DefaultIfEmpty(0).Max());
            ClientCard enemyTarget = Enemy.GetMonsters()
                .Where(m => m.IsFaceup() && !IsEquippedByOwnCard(m) && (m.Defense < maxMyAtk || m.Attack >= 1800 || BossWinConditionCards.Contains(Canonical(m))))
                .OrderByDescending(m => m.Attack)
                .FirstOrDefault();

            if (enemyTarget != null)
            {
                AI.SelectCard(enemyTarget);
                return true;
            }

            // Solo si no hay amenaza rival util, reciclar un Flip propio (no equipado)
            ClientCard selfFlip = Bot.GetMonsters()
                .FirstOrDefault(m => m.IsFaceup() && !IsEquippedByOwnCard(m) && (m.HasType(CardType.Flip) || DefensiveSetMonsters.Contains(Canonical(m))));
            if (selfFlip != null)
            {
                AI.SelectCard(selfFlip);
                return true;
            }
            return false;
        }

        // -------------------------------------------------------------------------
        // Seleccion de cartas (descartes inteligentes y objetivos seguros)
        // -------------------------------------------------------------------------

        private int DiscardKeepScore(ClientCard c, IList<ClientCard> hand)
        {
            if (c == null) return 0;
            int id = Canonical(c);
            if (ExodiaPieceIds.Contains(id)) return 10000; // NUNCA descartar piezas de Exodia!
            if (id == CardId.SinisterSerpent) return 1;
            if (id == CardId.NightAssailant) return 5;
            if (id == CardId.ThunderDragon && hand.Count(x => Canonical(x) == CardId.ThunderDragon) >= 2) return 10;
            if (BossWinConditionCards.Contains(id)) return 100;
            if (HasExodiaInKnownZones() && ExodiaSearchRecoveryCards.Contains(id)) return 95;
            if (c.IsMonster() && c.Level >= 5 && Bot.GetMonsters().Count == 0) return 20; // tributo atascado
            if (hand.Count(x => Canonical(x) == id) >= 2) return 30; // duplicado
            return 50;
        }

        public override IList<ClientCard> OnSelectCard(IList<ClientCard> cards, int min, int max, long hint, bool cancelable)
        {
            IList<ClientCard> baseRes = base.OnSelectCard(cards, min, max, hint, cancelable);
            if (baseRes != null) return baseRes;

            // Regla prioritaria: si estamos resolviendo un equipo o buff propio, nunca elegir monstruos rivales
            ClientCard solvingOwn = Duel.CurrentChain.LastOrDefault(c => c != null && c.Controller == 0) ?? _lastBotActivatedCard;
            bool isSelfBuffOrEquip = _pendingFriendlyBuff || hint == HintMsg.Equip || hint == HintMsg.Self
                || (solvingOwn != null && (SelfBuffCards.Contains(Canonical(solvingOwn))
                    || (solvingOwn.HasType(CardType.Equip) && Canonical(solvingOwn) != CardId.SnatchSteal)));
            _pendingFriendlyBuff = false;

            if (isSelfBuffOrEquip)
            {
                IList<ClientCard> selfCards = cards
                    .Where(c => c != null && c.Controller == 0)
                    .OrderByDescending(c => c.Attack)
                    .ToList();
                if (selfCards.Count >= min)
                    return Util.CheckSelectCount(selfCards, cards, min, max);
            }

            // Respetar cualquier AI.SelectCard(...) especifico en cola antes de aplicar heuristicas genericas
            if (AI.HasPendingSelector())
                return null;

            // Regla: al descartar (Graceful Charity, Lightning Vortex, etc.), conservar jefes/win-conditions y NUNCA descartar Exodia
            if (hint == HintMsg.Discard)
            {
                IList<ClientCard> ordered = cards
                    .Where(c => c != null)
                    .OrderBy(c => DiscardKeepScore(c, cards))
                    .ToList();
                return Util.CheckSelectCount(ordered, cards, min, max);
            }

            // Regla Exodia: al buscar o recuperar cartas del Deck/Cementerio, priorizar piezas de Exodia faltantes en la mano
            if (cards.Any(IsExodiaPiece) && (hint == HintMsg.AddToHand || hint == HintMsg.Self || cards.All(c => c != null && c.Controller == 0)))
            {
                bool isSearchOrAdd = hint == HintMsg.AddToHand
                    || cards.Any(c => c != null && (c.Location == CardLocation.Deck || c.Location == CardLocation.Grave));
                if (isSearchOrAdd)
                {
                    IList<ClientCard> exodiaOrder = cards
                        .Where(c => c != null && c.Controller == 0)
                        .OrderByDescending(ExodiaSearchPriority)
                        .ToList();
                    if (exodiaOrder.Count >= min)
                        return Util.CheckSelectCount(exodiaOrder, cards, min, max);
                }
            }

            // Regla: al voltear boca abajo / cambiar posicion, evitar objetivos propios con equipo
            if (hint == HintMsg.Facedown || hint == HintMsg.FacedownDefense || hint == HintMsg.PosChange)
            {
                IList<ClientCard> safeEnemy = cards
                    .Where(c => c != null && c.Controller == 1 && !IsEquippedByOwnCard(c))
                    .OrderByDescending(c => c.Attack)
                    .ToList();
                if (safeEnemy.Count >= min)
                    return Util.CheckSelectCount(safeEnemy, cards, min, max);
                IList<ClientCard> safeAny = cards.Where(c => c != null && !IsEquippedByOwnCard(c)).ToList();
                if (safeAny.Count >= min)
                    return Util.CheckSelectCount(safeAny, cards, min, max);
            }

            // Regla general: si la seleccion mezcla cartas propias y rivales y no es invocacion/tributo/material,
            // priorizar siempre las cartas del rival (Controller == 1) para no perjudicarse a si mismo
            bool isOwnCostOrSummon = hint == HintMsg.Release || hint == HintMsg.Tribute
                || hint == HintMsg.Summon || hint == HintMsg.SpSummon
                || hint == HintMsg.FusionMaterial || hint == HintMsg.SynchroMaterial
                || hint == HintMsg.XyzMaterial || hint == HintMsg.LinkMaterial;

            if (!isOwnCostOrSummon)
            {
                IList<ClientCard> enemyCards = cards
                    .Where(c => c != null && c.Controller == 1)
                    .OrderByDescending(c => c.Attack)
                    .ToList();
                if (enemyCards.Count >= min)
                    return Util.CheckSelectCount(enemyCards, cards, min, max);
            }
            return null;
        }
    }
}
