import Phaser from 'phaser';
import {
  CONTAINER_FLOOR,
  CONTAINER_LEFT,
  CONTAINER_RIGHT,
  CONTAINER_TOP,
  DANGER_LINE_Y,
  FONT_FAMILY,
  GAME_HEIGHT,
  GAME_WIDTH,
  HEADER_TEXT_HEIGHT,
  PANEL_BOTTOM,
  PANEL_DIVIDER_Y,
  PANEL_LEFT,
  PANEL_RIGHT,
  PANEL_TOP,
  UI_FONT_FAMILY,
  WALL_THICKNESS,
} from '../config/gameConfig';
import type { GameMode } from '../config/gameConfig';
import {
  CAT_LEVELS,
  GOLDEN_GLOW_TEXTURE,
  MAX_CAT_LEVEL,
  getCatData,
  pickWeightedSpawnLevel,
  portraitTextureKeyForLevel,
  silhouetteTextureKeyForLevel,
  textureKeyForLevel,
  tierColor,
} from '../config/catData';
import type { WorldZoneKey } from '../config/worldZones';
import { BG_FRAME_COUNT, backgroundFrameTextureKey, zoneForLevel } from '../config/worldZones';
import { Cat } from '../entities/Cat';
import { registerMergeSystem } from '../systems/MergeSystem';
import { DangerLineSystem } from '../systems/DangerLineSystem';
import { ScoreSystem } from '../systems/ScoreSystem';
import { ComboSystem, MAX_COMBO_TIER, comboLabel } from '../systems/ComboSystem';
import { GAIN_PER_MERGE, PurrMeterSystem } from '../systems/PurrMeterSystem';
import { AudioSystem } from '../systems/AudioSystem';
import { IdleSystem } from '../systems/IdleSystem';
import { CollectionSystem } from '../systems/CollectionSystem';
import { StatsSystem } from '../systems/StatsSystem';
import { ACHIEVEMENTS, AchievementSystem } from '../systems/AchievementSystem';
import { QuestSystem } from '../systems/QuestSystem';
import type { ActiveQuest } from '../systems/QuestSystem';
import { COSMETIC_OPTIONS, CosmeticsSystem, THEME_OPTIONS } from '../systems/CosmeticsSystem';
import { loadTheme } from '../systems/ThemeLoader';
import type { DailyModifier } from '../config/dailyChallenges';
import { todayKey, todaysModifier, createSeededRNG } from '../config/dailyChallenges';
import { LeaderboardSystem } from '../systems/LeaderboardSystem';
import { DailyChallengeSystem } from '../systems/DailyChallengeSystem';
import { SettingsSystem } from '../systems/SettingsSystem';
import { OnboardingSystem } from '../systems/OnboardingSystem';
import { CurrencySystem, fishEarnedForScore } from '../systems/CurrencySystem';
import { ensureAmbientMusic, setMusicMuted } from '../systems/MusicSystem';
import { monetization } from '../systems/MonetizationSystem';
import { StoreSystem } from '../systems/StoreSystem';
import { THEME, createButton, createIconButton, createPanel, drawIconGlyph, setContainerInteractive } from '../ui/uiKit';
import { REVIVE_COST_FISH } from '../config/gameConfig';
import {
  openFacebookShare,
  openTwitterShare,
  openWhatsAppShare,
  shareViaWebShare,
} from '../systems/socialShare';
import type { ShareContent } from '../systems/socialShare';

/** Minimum time between drops, so spam-tapping can't stack cats on top of each other instantly. */
const DROP_COOLDOWN_MS = 350;

/** How strong the cream wash over the arena is per zone. Every zone used to share one 0.38, but the
 * Backyard art is by far the busiest (saturated flowers, a bright red yarn ball and a sleeping cat
 * right where the pile forms), so cats got lost in it; it gets a heavier wash. */
const ARENA_WASH_ALPHA: Record<WorldZoneKey, number> = {
  home: 0.38,
  backyard: 0.6,
  forest: 0.38,
  jungle: 0.38,
  savannah: 0.38,
};
/** Chance a rolled cat is a rare Golden Cat (doc: ~2-5%, nudged up for MVP visibility). */
const GOLDEN_CAT_CHANCE = 0.08;
const PURR_BAR_HEIGHT = 11;
/** A "Clutch Save" only counts (and only pays out) if the danger lasted at least this long — a half-second flicker isn't a save. */
const CLUTCH_SAVE_MIN_DANGER_MS = 800;
const CLUTCH_SAVE_BONUS = 25;
/** Danger line color ramps from calm orange to alarm red as progress (0..1) climbs. */
const DANGER_COLOR_START = 0xffa53d;
const DANGER_COLOR_END = 0xe0463f;
/** Cheetah and up count as "Big Cats" — the header's headline stat, and where discoveries start getting the bigger cinematic treatment. */
const BIG_CAT_LEVEL = 7;
/** Lion is the mid-game "king" milestone; three Legendary+ tiers now exist above it. */
const LION_LEVEL = 10;
/** One-time bonus for the Lion cinematic moment (first-ever Lion). */
const LION_DISCOVERY_BONUS = 200;
/** One-time bonus for the Celestial Cat cinematic (first-ever true final form). */
const CELESTIAL_DISCOVERY_BONUS = 500;
/** One-time bonus for a "New Species" cinematic (Big Cats other than Lion/Celestial, which have their own bespoke moments and bonuses). */
const NEW_SPECIES_BONUS = 100;
/** Accent color for achievement-unlock banners — distinct from the cat-discovery gold. */
const ACHIEVEMENT_ACCENT = 0x8ec6ff;
/**
 * The "Vaporize" mechanic — merging up to one of these levels unleashes a shockwave that clears
 * every cat at this level's own value and below, so a Kitten never spends the rest of a run
 * permanently buried under a Tiger. Deliberately just these two rare, high-ceiling moments
 * (Tiger, Celestial Cat) rather than the wider "every Big Cat merge" version floated originally —
 * that constant version breaks the genre's one rule (nothing disappears except by merging) often
 * enough to undercut the danger-line's whole pile-management tension. Two lifetime-rare triggers
 * keep it a payoff for reaching the run's two biggest milestones instead of a standing safety net.
 * Value = the highest level cleared (so level 9 -> clears 1-2, matching the original N-7 pitch;
 * level 13 -> clears 1-6).
 */
const VAPORIZE_TRIGGERS: Record<number, number> = { 9: 2, 13: 6 };
/** How long physics pauses for the shockwave to visually sweep through before cats are cleared —
 * long enough to read as a beat, short enough not to feel like the game hung. */
const VAPORIZE_FREEZE_MS = 500;
/** Shared between buildCatsTab (layout) and openCollectionBook (re-scaling on open) so they can't drift apart. */
const COLLECTION_CELL_IMAGE_HEIGHT = 50;
/** Flavor text for the once-per-run "you've reached a new area" banner — home has none, it's the starting zone. */
const ZONE_TRANSITION_TEXT: Partial<Record<WorldZoneKey, { emoji: string; title: string }>> = {
  backyard: { emoji: '🌿', title: 'THE OUTSIDE WORLD AWAITS' },
  forest: { emoji: '🌲', title: 'ENTERING THE WILD' },
  jungle: { emoji: '🐆', title: 'THE JUNGLE CALLS' },
  savannah: { emoji: '👑', title: 'WHERE THE WILD KINGS ROAM' },
};

type CollectionBookTab = 'cats' | 'quests' | 'stats' | 'style';

/**
 * Core loop: aim a hovering cat left/right, drop it, merge same-level pairs on contact,
 * score the merges, and end the run if a resting cat sits above the danger line too long.
 */
export class GameScene extends Phaser.Scene {
  /** The cat currently hovering in the arena, about to be dropped — this IS the "what's next" indicator now. */
  private dropLevel = 1;
  private dropIsGolden = false;
  private highestLevelThisRun = 1;
  // True from the moment score first crosses targetScore this run, in Challenge mode — drives
  // both the live crossing celebration (fires once, in the onMerge handler) and the HUD's
  // ✅/🎯 state, and finalizeGameOver reads this instead of recomputing the same comparison.
  private challengeBeatenThisRun = false;

  // Two stacked layers crossfaded against each other rather than one Image with setTexture() —
  // a hard cut between two frames that only differ by a sliver (a leaf drifting, a bird's wing)
  // doesn't read as motion, it reads as a flicker/pop. Dissolving between them over most of each
  // frame's hold time is what actually sells "gently animated," the same trick a live-wallpaper
  // app uses to loop a handful of stills. bgLayers[bgFrontLayerIdx] is the currently-visible one.
  private bgLayers: [Phaser.GameObjects.Image, Phaser.GameObjects.Image] = [null!, null!];
  private bgFrontLayerIdx: 0 | 1 = 0;
  private currentZoneKey: WorldZoneKey = 'home';
  /** The cream wash over the arena (see buildPanel) — its strength depends on the current zone. */
  private arenaWash?: Phaser.GameObjects.Rectangle;
  /** 1-indexed to match the source art's own "Frame 1".."Frame 4" labeling — the front layer's. */
  private bgFrameIndex = 1;
  private bgFrameTimer?: Phaser.Time.TimerEvent;

  private collection = new CollectionSystem();
  // Lifetime meta-progression systems (Phase 4) — never reset in create(), unlike combo/purrMeter.
  private stats = new StatsSystem();
  private achievements = new AchievementSystem();
  private cosmetics = new CosmeticsSystem();
  private bigCatText!: Phaser.GameObjects.Text;

  private collectionBookContainer!: Phaser.GameObjects.Container;
  private collectionBookTab: CollectionBookTab = 'cats';
  private collectionTabButtons: {
    key: CollectionBookTab;
    text: Phaser.GameObjects.Text;
    pill: Phaser.GameObjects.Graphics;
    pillW: number;
    pillH: number;
  }[] = [];
  private catsTabContainer!: Phaser.GameObjects.Container;
  private questsTabContainer!: Phaser.GameObjects.Container;
  private statsTabContainer!: Phaser.GameObjects.Container;
  private styleTabContainer!: Phaser.GameObjects.Container;
  private collectionCells: {
    level: number;
    image: Phaser.GameObjects.Image;
    name: Phaser.GameObjects.Text;
    tier: Phaser.GameObjects.Text;
  }[] = [];
  private collectionButtonBounds = { x: 0, y: 0, radius: 22 };
  private cosmeticSwatchBounds: { id: string; x: number; y: number; radius: number }[] = [];
  private themeSwatchBounds: { id: string; x: number; y: number; radius: number }[] = [];

  private pauseButtonBounds = { x: 0, y: 0, radius: 22 };
  private pauseContainer!: Phaser.GameObjects.Container;
  private setMusicButtonLabel!: (label: string) => void;
  private setSfxButtonLabel!: (label: string) => void;
  private setHapticsButtonLabel!: (label: string) => void;
  private isPaused = false;
  // Re-read fresh in create(), not a field initializer here — a field initializer only runs once
  // at Scene construction (game boot), but scene.start()/restart() reuse the same Scene object
  // without re-running the constructor. Without this, a mute toggle made in MenuScene (which
  // *does* get freshly constructed each time) would never be seen by an already-alive GameScene.
  private settings!: SettingsSystem;
  private onboarding!: OnboardingSystem;
  private onboardingContainer!: Phaser.GameObjects.Container;
  /** How many of this scene's modals currently "own" the one pushState history entry — see
   * pushModalHistoryEntry/handleBackButton. Only ever 0 or 1 today (every modal here is mutually
   * exclusive), kept as a counter rather than a boolean so that stays true even if that changes. */
  private modalHistoryDepth = 0;

  private dropPreviewImage!: Phaser.GameObjects.Image;
  private dropPreviewGlow!: Phaser.GameObjects.Image;
  private aimGuide!: Phaser.GameObjects.Graphics;
  private dropPreviewX = GAME_WIDTH / 2;
  /** True while a purr-bar tap is being handled, so the same gesture doesn't also commit a drop. */
  private suppressNextDrop = false;

  private scoreValueText!: Phaser.GameObjects.Text;
  private bestValueText!: Phaser.GameObjects.Text;
  private dangerLineGraphics!: Phaser.GameObjects.Graphics;
  private dangerWarningText!: Phaser.GameObjects.Text;
  private gameOverContainer!: Phaser.GameObjects.Container;
  private finalScoreText!: Phaser.GameObjects.Text;
  private finalCatPortrait!: Phaser.GameObjects.Image;
  private finalCatGlow!: Phaser.GameObjects.Image;
  private newBestBanner!: Phaser.GameObjects.Text;
  private reviveOfferContainer!: Phaser.GameObjects.Container;
  private reviveCostText!: Phaser.GameObjects.Text;
  private reviveWithFishButton!: Phaser.GameObjects.Container;
  private reviveWithAdButton!: Phaser.GameObjects.Container;
  private reviveDeclineButton!: Phaser.GameObjects.Text;
  private reviveOfferCenterY = 0;
  private doubleFishButton!: { container: Phaser.GameObjects.Container; text: Phaser.GameObjects.Text; setLabel: (s: string) => void };
  // Bridges the per-call fishEarned value from finalizeGameOver() into the button's tap-time
  // closure (built once, at scene construction, so it can't close over a stale per-run local).
  private pendingDoubleFishAmount = 0;
  // One revive offer per run, spent or declined — see triggerGameOver/showReviveOffer.
  private hasUsedRevive = false;
  private purrBarFill!: Phaser.GameObjects.Graphics;
  private purrBarTrack!: Phaser.GameObjects.Graphics;
  private purrBarY = 0;
  private purrBarLeft = 0;
  private purrBarWidth = 0;

  /** Guards against re-triggering the once-per-episode warning sound / screen shake every frame. */
  private hasPlayedDangerWarning = false;
  private hasShakenThisDanger = false;

  private score = new ScoreSystem();
  private combo = new ComboSystem();
  private purrMeter = new PurrMeterSystem();
  private audio = new AudioSystem(this);
  private dangerLine!: DangerLineSystem;
  private idleSystem!: IdleSystem;
  private pauseQuestLabels: Phaser.GameObjects.Text[] = [];
  /** Disarms the Pause menu's "tap Menu again to leave" confirmation (set in buildPauseOverlay). */
  private resetMenuConfirm: () => void = () => {};
  private store = new StoreSystem();
  private catnipButton!: { container: Phaser.GameObjects.Container; setLabel: (s: string) => void };
  private laserButton!: { container: Phaser.GameObjects.Container; setLabel: (s: string) => void };
  private missionTrackerContainer!: Phaser.GameObjects.Container;
  private missionPillText?: Phaser.GameObjects.Text;
  /** The cat after the one currently hovering — rolled ahead so the header can show it. */
  private nextLevel = 1;
  private nextIsGolden = false;
  private nextPreviewImage?: Phaser.GameObjects.Image;
  private nextPreviewRing?: Phaser.GameObjects.Arc;
  /** Best score as it stood when this run began — ScoreSystem bumps `best` live on every merge, so
   * by the time a run passes its old record `best` already equals `score` and can't say "new". */
  private runStartBest = 0;
  private newBestAnnouncedThisRun = false;
  private isTargetingLaser = false;
  private lastDroppedCat: Cat | null = null;
  
  private canDrop = true;
  private isGameOver = false;

  // Read once at create() rather than live — a player who toggles their OS setting mid-run
  // shouldn't have effects change out from under them mid-combo. Screen shake and the camera
  // zoom-punch are the two effects strong enough to matter for vestibular sensitivity; particle
  // bursts, tints, and text pops stay as-is since they carry the actual feedback (a combo, a
  // milestone) that reduced motion is about toning down harshness, not going silent.
  private prefersReducedMotion = false;

  // Game mode (see MenuScene) — 'normal' unless launched otherwise via init(data).
  private mode: GameMode = 'normal';
  private modifier: DailyModifier | null = null;
  private dangerLineY = DANGER_LINE_Y;
  // Same reasoning as `settings` above — freshly constructed in create(), not here, so a
  // restart mid-session (or the calendar day rolling over) doesn't read stale state.
  private leaderboard!: LeaderboardSystem;
  private dailyChallenge!: DailyChallengeSystem;
  private currency!: CurrencySystem;
  private quests!: QuestSystem;

  constructor() {
    super('Game');
  }

  private challengeSeed?: string;
  private targetScore?: number;
  private rng: () => number = Math.random;

  /** Phaser calls this before create(), with whatever was passed to scene.start('Game', data). */
  init(data: { mode?: GameMode; challengeSeed?: string; targetScore?: number }) {
    this.mode = data.mode ?? 'normal';
    this.modifier = this.mode === 'daily' ? todaysModifier() : null;
    this.dangerLineY = DANGER_LINE_Y + (this.modifier?.dangerLineShiftPx ?? 0);
    this.challengeSeed = data.challengeSeed;
    this.targetScore = data.targetScore;

    if (this.mode === 'daily') {
      this.challengeSeed = todayKey();
    } else if (!this.challengeSeed) {
      this.challengeSeed = Date.now().toString();
    }
    this.rng = createSeededRNG(this.challengeSeed);
  }

  /** Phaser doesn't carry init() data forward across scene.restart() on its own — an
   * argument-less restart (or one that only re-passes `mode`) silently dropped a Challenge run's
   * seed/target, falling back to init()'s own fresh-Date.now()-seed default and no target at all:
   * "retry" quietly turned into "play someone else's challenge from scratch as a normal run."
   * Only Challenge mode's seed/target need to survive a restart on purpose — Daily always
   * re-derives its own seed from today's date regardless (see init()), and Normal/Zen restarting
   * into a *fresh* board rather than replaying the exact one you just quit is the behavior players
   * already expect from "restart." Both restart call sites (Pause's Restart button, Game Over's
   * tap-to-retry) build their data from this so neither can drift out of sync with the other. */
  private restartData(): { mode: GameMode; challengeSeed?: string; targetScore?: number } {
    if (this.mode !== 'challenge') {
      return { mode: this.mode };
    }
    return { mode: this.mode, challengeSeed: this.challengeSeed, targetScore: this.targetScore };
  }

  /** Routes every screen shake through the reduced-motion check in one place, rather than
   * repeating `if (this.prefersReducedMotion) return;` at each of the 5 call sites. */
  private shakeCamera(duration: number, intensity: number) {
    if (this.prefersReducedMotion) {
      return;
    }
    this.cameras.main.shake(duration, intensity);
  }

  create() {
    // restart()/scene.start() reuse this Scene object, so class-field initializers only ever run
    // once — these lists still held the PREVIOUS run's (now destroyed) Text objects when the second
    // run's create() reached handleQuestProgress() -> refreshMissionTracker() near the top, which
    // called setText() on a destroyed Text and threw. create() died there, so the Menu's Play
    // button (and everything after it) appeared dead after one finished game. Cleared before
    // anything in create() can touch them; buildMissionTracker()/buildPauseOverlay() refill them.
    this.leavingGameOver = false;
    this.missionPillText = undefined;
    this.nextPreviewImage = undefined;
    this.nextPreviewRing = undefined;
    this.pauseQuestLabels = [];
    this.lastDroppedCat = null;
    this.prefersReducedMotion =
      typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.isPaused = false;
    this.modalHistoryDepth = 0;
    // Removed first — restart()/scene.start() reuse this Scene object rather than reconstructing
    // it, so without this a second create() would register a second listener on top of the first.
    window.removeEventListener('popstate', this.handleBackButton);
    window.addEventListener('popstate', this.handleBackButton);
    this.settings = new SettingsSystem();
    this.leaderboard = new LeaderboardSystem();
    this.dailyChallenge = new DailyChallengeSystem();
    this.currency = new CurrencySystem();
    // Ad-quests are excluded entirely on web (monetization.isNative false there) — see
    // QuestSystem's own constructor doc for why a filtered-out pool beats a drawn-then-dead quest.
    this.quests = new QuestSystem(monetization.isNative);
    this.hasUsedRevive = false;
    this.audio.setSfxMuted(this.settings.sfxMuted);
    ensureAmbientMusic(this, this.settings.musicMuted);
    this.score.reset();
    this.runStartBest = this.score.best;
    this.newBestAnnouncedThisRun = false;
    // Fresh instances each run (restart() reuses this Scene object rather than reconstructing it,
    // so these need a hard reset the way `score` gets via .reset() — ScoreSystem keeps `best`
    // across runs on purpose, these two have nothing worth carrying over).
    this.combo = new ComboSystem();
    this.purrMeter = new PurrMeterSystem();
    this.highestLevelThisRun = 1;
    this.challengeBeatenThisRun = false;
    // A toast mid-animation when restart() tears down the display list never reaches its own
    // onComplete, which is the only thing that would otherwise flip toastActive back off — left
    // unreset, every showToast() call for the rest of this new run would queue silently forever
    // and never actually show anything.
    this.toastQueue = [];
    this.toastActive = false;
    this.currentZoneKey = zoneForLevel(1).key;
    this.isGameOver = false;
    this.canDrop = true;
    this.suppressNextDrop = false;
    this.hasPlayedDangerWarning = false;
    this.hasShakenThisDanger = false;
    // Kitten is never a merge *result* (only ever dropped), so it would otherwise sit permanently
    // "undiscovered" despite being the first cat every player sees — count it as known from the start.
    this.collection.discover(1);
    this.stats.recordGameStarted();
    this.handleQuestProgress(this.quests.recordGameStarted());

    // Inner play-area rect (CONTAINER_LEFT..CONTAINER_RIGHT, CONTAINER_TOP..CONTAINER_FLOOR) with
    // invisible walls of WALL_THICKNESS built inward from the panel's gray arena section (drawn in
    // buildPanel) — the panel's own fill/border is what reads visually as the container.
    // The arena starts at CONTAINER_TOP (the panel's score/arena divider) so cats can never
    // spawn into or overlap the score section above it.
    this.matter.world.setBounds(
      CONTAINER_LEFT,
      CONTAINER_TOP,
      CONTAINER_RIGHT - CONTAINER_LEFT,
      CONTAINER_FLOOR - CONTAINER_TOP,
      WALL_THICKNESS,
      true,
      true,
      false,
      true,
    );

    // The `top` wall above is deliberately off (cats have to be able to fall in from above
    // CONTAINER_TOP) — but nothing else stops a pile from growing forever, and Zen Mode has no
    // danger-line game over to end a run before that happens. Long enough Zen play (or, as found,
    // heavy rapid-drop testing) let cats climb high enough to render above the header/score bar,
    // clipping through UI that's meant to always stay on top. A single static ceiling pinned to
    // the very top of the canvas — well above the drop-in spawn point at CONTAINER_TOP + radius,
    // so it never interferes with a normal drop — keeps every cat inside the visible screen in
    // every mode, without touching the drop-in mechanic or the (much lower, unrelated) danger line.
    // `world.create` (not `add.rectangle`) so this is a plain physics body with no visible
    // sprite, matching the setBounds walls above rather than rendering a stray rectangle.
    this.matter.world.create(GAME_WIDTH / 2, -WALL_THICKNESS / 2, GAME_WIDTH, WALL_THICKNESS, {
      isStatic: true,
      label: 'ceiling',
    });

    // World backdrop — drawn first (and pinned behind everything) so it sits under the header,
    // the panel, and the arena's semi-transparent fill. Swaps as `highestLevelThisRun` crosses
    // into a new zone (see updateWorldBackground); baked to exactly GAME_WIDTH x GAME_HEIGHT so
    // it needs no scaling. Each zone is a 4-frame seamless loop, crossfaded frame-to-frame (see
    // startBackgroundLoop) rather than a hard cut between stills.
    this.bgLayers = [
      this.add.image(0, 0, backgroundFrameTextureKey(this.currentZoneKey, 1)).setOrigin(0, 0).setDepth(-100),
      this.add
        .image(0, 0, backgroundFrameTextureKey(this.currentZoneKey, 2))
        .setOrigin(0, 0)
        .setDepth(-100)
        .setAlpha(0),
    ];
    this.bgFrontLayerIdx = 0;
    this.bgFrameIndex = 1;
    this.startBackgroundLoop();

    this.buildHeaderText();
    this.buildPanel();

    // Danger line marker + its "about to lose" countdown text (hidden until triggered).
    this.dangerLineGraphics = this.add.graphics();
    this.drawDangerLine(DANGER_COLOR_START, 0.8);
    this.dangerLineGraphics.setVisible(this.mode !== 'zen'); // nothing to warn about if it can't end the run

    this.dangerWarningText = this.add
      .text(GAME_WIDTH / 2, this.dangerLineY + 8, '', {
        fontFamily: UI_FONT_FAMILY,
        fontSize: '16px',
        color: '#e0463f',
        fontStyle: 'bold',
      })
      .setOrigin(0.5, 0);

    // Stats section of the panel (yellow, per the sketch): Score (left) / Best (right), plus the
    // Purr Meter bar. No next-cat preview here — the hovering drop cat in the arena already
    // shows exactly what's about to fall, so a second "next" box was redundant. One compact line
    // per side instead of a label-over-number card — the arena gets the vertical space back.
    const statsTop = PANEL_TOP + 9;

    this.scoreValueText = this.add.text(PANEL_LEFT + 10, statsTop, `SCORE 0 (x${this.quests.scoreMultiplier.toFixed(1)})`, {
      fontFamily: UI_FONT_FAMILY,
      fontSize: '16px',
      fontStyle: '800',
      color: '#3a2b22',
    });

    // Text/color set for real by refreshTargetHud() right below — see its own doc comment for why
    // it's the single source of truth for this label instead of duplicating the ternary here.
    this.bestValueText = this.add
      .text(PANEL_RIGHT - 10, statsTop, '', {
        fontFamily: UI_FONT_FAMILY,
        fontSize: '16px',
        fontStyle: '800',
        color: '#3a2b22',
      })
      .setOrigin(1, 0);
    this.refreshTargetHud();

    this.buildPurrBar(statsTop + 22);

    this.catnipButton = createButton(this, 30, GAME_HEIGHT - 60, `x${this.store.catnip}`, THEME.info, {
      fontSize: 16,
      minWidth: 50,
      icon: 'restart', // 'restart' looks a bit like undo
      onTap: () => this.useCatnip(),
    });

    this.laserButton = createButton(this, GAME_WIDTH - 30, GAME_HEIGHT - 60, `x${this.store.laserPointer}`, THEME.danger, {
      fontSize: 16,
      minWidth: 50,
      icon: 'close', // 'close' looks a bit like delete/laser
      onTap: () => this.useLaserPointer(),
    });
    this.refreshConsumablesHud();
    this.buildMissionTracker();
    this.refreshMissionTracker();

    // The hovering "current drop" cat + its golden glow + a faint aim guide toward the floor.
    this.aimGuide = this.add.graphics();
    this.dropPreviewGlow = this.add.image(0, 0, GOLDEN_GLOW_TEXTURE);
    this.dropPreviewGlow.setBlendMode(Phaser.BlendModes.ADD);
    this.dropPreviewGlow.setTint(this.cosmetics.getSelectedColor());
    this.dropPreviewGlow.setVisible(false);
    this.tweens.add({
      targets: this.dropPreviewGlow,
      alpha: 0.5,
      duration: 480,
      yoyo: true,
      repeat: -1,
      ease: 'Sine.easeInOut',
    });
    this.dropPreviewImage = this.add.image(0, 0, textureKeyForLevel(1, this.cosmetics.getSelectedThemeId()));

    const rolled = this.rollLevel();
    this.dropLevel = rolled.level;
    this.dropIsGolden = rolled.isGolden;
    const rolledNext = this.rollLevel();
    this.nextLevel = rolledNext.level;
    this.nextIsGolden = rolledNext.isGolden;
    this.updateDropPreview();
    this.updateNextPreview();
    this.updateDropPreviewPosition(this.dropPreviewX);

    this.gameOverContainer = this.buildGameOverOverlay();
    this.reviveOfferContainer = this.buildReviveOfferOverlay();
    this.collectionBookContainer = this.buildCollectionBookOverlay();
    this.pauseContainer = this.buildPauseOverlay();
    this.onboarding = new OnboardingSystem();
    this.onboardingContainer = this.buildOnboardingOverlay();
    // Every one of these overlays lives in the display list for the whole scene session, only
    // ever toggled via setVisible — which does NOT disable input on their interactive children
    // (see setContainerInteractive's own doc comment for the real bug this caused live: a hidden
    // overlay's button could silently swallow a tap meant for whichever overlay actually is
    // showing). All five start fully non-interactive; each open*/close* method below re-enables
    // its own and disables it again on close.
    setContainerInteractive(this.gameOverContainer, false);
    setContainerInteractive(this.reviveOfferContainer, false);
    setContainerInteractive(this.collectionBookContainer, false);
    setContainerInteractive(this.pauseContainer, false);
    setContainerInteractive(this.onboardingContainer, false);
    const showOnboarding = !this.onboarding.hasSeenIntro;
    this.onboardingContainer.setVisible(showOnboarding);
    if (showOnboarding) {
      setContainerInteractive(this.onboardingContainer, true);
      this.pushModalHistoryEntry();
    }

    registerMergeSystem(this.matter.world, {
      onMerge: ({ newLevel, x, y, isGolden }) => {
        const { combo, multiplier } = this.combo.registerMerge();
        const basePoints = getCatData(newLevel).points * multiplier * (isGolden ? 2 : 1);
        const points = Math.round(basePoints * this.quests.scoreMultiplier);

        // Checked before collection.discover() mutates state — updateWorldBackground fires its
        // own once-per-run zone banner and needs to know whether a cat-discovery banner/cinematic
        // is also about to fire this same merge, so it can wait its turn instead of colliding.
        const willDiscoverThisMerge = !this.collection.isDiscovered(newLevel);

        this.score.add(points);
        this.refreshScoreText();
        // The live "beat the friend's target" moment — fires once, the instant score first
        // crosses it (score only ever goes up, so this can never re-fire this run). Reuses
        // spawnCelebrationBurst (normally reserved for the game-over screen's new-best reveal)
        // right at the triggering merge instead of a new effect.
        if (
          this.mode === 'challenge' &&
          this.targetScore !== undefined &&
          !this.challengeBeatenThisRun &&
          this.score.score >= this.targetScore
        ) {
          this.challengeBeatenThisRun = true;
          this.showToast(`🎯 Target beaten! (${this.targetScore})`);
          this.spawnCelebrationBurst(x, y);
          this.refreshTargetHud();
        }
        // The header's BEST tracks the score live, so passing the old record changes nothing the
        // eye can catch — it just reads "BEST 4200" next to "SCORE 4200". Call it out once, the
        // moment it happens (the Game Over banner still covers the final result). Not for a
        // player's very first run (anything beats 0) or Challenge mode, whose HUD is about the
        // friend's target rather than the personal best.
        if (
          !this.newBestAnnouncedThisRun &&
          this.mode !== 'challenge' &&
          this.runStartBest > 0 &&
          this.score.score > this.runStartBest
        ) {
          this.newBestAnnouncedThisRun = true;
          this.showCelebrationBanner({
            portraitEmoji: '🏆',
            eyebrow: 'NEW PERSONAL BEST',
            title: `${this.score.score}!`,
            accentColor: 0xffd873,
            // Bigger and longer than a discovery banner (this is the moment people screenshot), and
            // lower than that banner's spot so both can be up at once.
            yOffset: 96,
            scale: 1.3,
            holdMs: 2400,
          });
          this.spawnCelebrationBurst(GAME_WIDTH / 2, CONTAINER_TOP + 150);
          this.spawnConfetti();
          this.vibrate([40, 40, 40, 40, 120]);
        }
        this.audio.playMergeTone(newLevel);
        // Scales with combo the same way the popup's screen shake does — a short tap for a
        // single merge, a longer double-buzz once a real chain is going.
        this.vibrate(combo >= MAX_COMBO_TIER ? [25, 30, 25, 30, 40] : combo >= 2 ? [15, 25, 15] : 12);
        this.showMergeBurst(x, y, isGolden);
        this.highestLevelThisRun = Math.max(this.highestLevelThisRun, newLevel);
        this.updateWorldBackground(this.highestLevelThisRun, willDiscoverThisMerge);
        this.handleQuestProgress(this.quests.recordLevelReached(newLevel));

        this.purrMeter.addProgress(GAIN_PER_MERGE * (this.modifier?.purrGainMultiplier ?? 1));
        this.refreshPurrBar();

        this.stats.recordMerge();
        this.handleQuestProgress(this.quests.recordMerge());
        this.tryUnlockAchievement('first_merge');
        if (isGolden) {
          this.tryUnlockAchievement('first_golden');
          this.handleQuestProgress(this.quests.recordGolden());
        }
        if (this.stats.get().totalCatsMerged >= 100) {
          this.tryUnlockAchievement('merged_100');
        }

        if (combo >= 2) {
          this.showComboPopup(combo, x, y);
        }
        this.stats.recordCombo(combo);
        this.handleQuestProgress(this.quests.recordCombo(combo));
        if (combo >= 5) {
          this.tryUnlockAchievement('combo_5');
        }

        if (newLevel >= BIG_CAT_LEVEL) {
          this.stats.recordBigCat();
          this.refreshBigCatText();
        }
        if (newLevel === LION_LEVEL) {
          this.stats.recordLion();
          // Silent: the Lion cinematic below is already the celebration for this moment —
          // a second banner popping up mid-cinematic would just be visual clutter.
          this.tryUnlockAchievement('first_lion', { silent: true });
        }
        if (newLevel === MAX_CAT_LEVEL) {
          this.tryUnlockAchievement('first_celestial', { silent: true });
        }

        if (this.collection.discover(newLevel)) {
          if (newLevel === LION_LEVEL) {
            this.showLionCinematic();
          } else if (newLevel === MAX_CAT_LEVEL) {
            this.showCelestialCinematic();
          } else if (newLevel >= BIG_CAT_LEVEL) {
            this.showNewSpeciesCinematic(newLevel);
          } else {
            this.showDiscoveryBanner(newLevel);
          }
        }

        // Independent of the discovery cinematics above (which are one-time-ever unlocks) — this
        // fires on *every* run that merges up to level 9 or 13, not just the first.
        const vaporizeThreshold = VAPORIZE_TRIGGERS[newLevel];
        if (vaporizeThreshold !== undefined) {
          this.triggerVaporize(vaporizeThreshold, x, y);
        }
      },
      onHardImpact: (catA, catB) => {
        // Either call can be a no-op if that cat is still cooling down from its last flinch (see
        // Cat.playStartledSquash) — only play the sound if at least one of them actually reacted,
        // so a single hard landing's repeated Matter collision events read as one flinch.
        const reacted = [catA.playStartledSquash(), catB.playStartledSquash()].some(Boolean);
        if (reacted) {
          this.audio.playStartled();
        }
      },
    });

    this.idleSystem = new IdleSystem(this, this.audio);

    this.dangerLine = new DangerLineSystem({
      dangerLineY: this.dangerLineY,
      onDangerTick: (secondsRemaining, progress) => {
        this.dangerWarningText.setText(`⚠ MEOW MELTDOWN ${secondsRemaining.toFixed(1)}s`);
        if (!this.hasPlayedDangerWarning) {
          this.hasPlayedDangerWarning = true;
          this.audio.playDangerWarning();
          // A slow heartbeat-like pulse while the warning is up adds tension without changing
          // the text's actual readability — it settles back to rest the instant the board clears.
          this.tweens.add({
            targets: this.dangerWarningText,
            scale: 1.1,
            duration: 260,
            yoyo: true,
            repeat: -1,
            ease: 'Sine.easeInOut',
          });
        }
        this.updateDangerVisuals(progress);
      },
      onSafe: (dangerDurationMs) => {
        this.dangerWarningText.setText('');
        this.tweens.killTweensOf(this.dangerWarningText);
        this.dangerWarningText.setScale(1);
        this.resetDangerVisuals();
        if (dangerDurationMs >= CLUTCH_SAVE_MIN_DANGER_MS) {
          this.showClutchSave();
        }
      },
      onGameOver: () => this.triggerGameOver(),
    });

    this.input.on('pointerdown', (pointer: Phaser.Input.Pointer) => {
      if (this.isGameOver || this.isPaused || this.onboardingContainer.visible) {
        return;
      }

      if (this.isTargetingLaser) {
        const clickedCats: Cat[] = [];
        for (const body of this.matter.world.getAllBodies()) {
          const cat = body.gameObject;
          if (cat instanceof Cat) {
            const dist = Phaser.Math.Distance.Between(pointer.x, pointer.y, cat.x, cat.y);
            if (dist <= getCatData(cat.level).radius) {
              clickedCats.push(cat);
            }
          }
        }
        
        if (clickedCats.length > 0) {
          clickedCats.sort((a, b) => Phaser.Math.Distance.Between(pointer.x, pointer.y, a.x, a.y) - Phaser.Math.Distance.Between(pointer.x, pointer.y, b.x, b.y));
          
          if (this.store.useLaserPointer()) {
            const target = clickedCats[0];
            target.destroy();
            this.showToast('Zapped! ⚡');
            this.refreshConsumablesHud();
          }
        }
        
        this.isTargetingLaser = false;
        this.laserButton.container.setAlpha(1);
        this.suppressNextDrop = true;
        return;
      }

      this.audio.unlock(); // must happen from a real user gesture; harmless to call every tap

      if (this.isPointOnPauseButton(pointer.x, pointer.y)) {
        this.openPause();
        this.suppressNextDrop = true;
        return;
      }

      if (this.collectionBookContainer.visible) {
        const tabHit = this.hitTestCollectionTab(pointer.x, pointer.y);
        if (tabHit) {
          this.setCollectionBookTab(tabHit);
          this.suppressNextDrop = true;
          return;
        }
        if (this.collectionBookTab === 'style') {
          const swatchHit = this.hitTestCosmeticSwatch(pointer.x, pointer.y);
          if (swatchHit) {
            this.selectCosmetic(swatchHit);
            this.suppressNextDrop = true;
            return;
          }
          const themeHit = this.hitTestThemeSwatch(pointer.x, pointer.y);
          if (themeHit) {
            void this.selectTheme(themeHit);
            this.suppressNextDrop = true;
            return;
          }
        }
        this.closeCollectionBook();
        this.suppressNextDrop = true;
        return;
      }

      if (this.isPointOnCollectionButton(pointer.x, pointer.y)) {
        this.openCollectionBook();
        this.suppressNextDrop = true;
        return;
      }

      if (this.purrMeter.isReady && this.isPointOnPurrBar(pointer.x, pointer.y)) {
        this.activateYarnBall();
        this.suppressNextDrop = true;
        return;
      }

      this.suppressNextDrop = false;
      this.updateDropPreviewPosition(pointer.x);
    });

    this.input.on('pointermove', (pointer: Phaser.Input.Pointer) => {
      if (
        this.isGameOver ||
        this.isPaused ||
        this.suppressNextDrop ||
        this.collectionBookContainer.visible ||
        this.onboardingContainer.visible
      ) {
        return;
      }
      this.updateDropPreviewPosition(pointer.x);
    });

    this.input.on('pointerup', () => {
      if (this.isGameOver || this.isPaused || this.collectionBookContainer.visible || this.onboardingContainer.visible) {
        return;
      }
      if (this.suppressNextDrop) {
        this.suppressNextDrop = false;
        return;
      }
      this.commitDrop();
    });
  }

  /**
   * Header text sits directly on the canvas backdrop, above the panel — that backdrop is a
   * placeholder for the evolving world art (Cosy Room -> Jungle -> Savannah, per the plan),
   * so this stays minimal until a real logo/identity replaces it.
   */
  private buildHeaderText() {
    // A white stroke keeps this legible over every zone backdrop, from a bright cosy room to a
    // dark forest to an orange sunset — a plain fill alone only worked against the old flat pink.
    // Swaps to a mode badge in Zen/Daily instead of adding a second header line — the title is
    // branding-only during play, so it's the cheapest slot to repurpose as a mode indicator.
    const titleText =
      this.mode === 'zen'
        ? '🌙 Zen Mode'
        : this.mode === 'daily' && this.modifier
          ? `📅 ${this.modifier.name}`
          : '🐱 Cat-astrophe';
    this.add
      .text(GAME_WIDTH / 2, HEADER_TEXT_HEIGHT / 2, titleText, {
        fontFamily: FONT_FAMILY,
        fontSize: this.mode === 'normal' ? '26px' : '21px',
        color: '#3a2b22',
        fontStyle: 'bold',
        stroke: '#fdf6ec',
        strokeThickness: 5,
      })
      .setOrigin(0.5);

    // Big Cats count, top-left of the header — symmetric with the Collection Book button, +1 per
    // Cheetah-or-bigger ever merged (lifetime, via StatsSystem), tapping into the Collection
    // Book's Stats tab. Was a Lion-only "crown" count, but "👑 0" told a new player nothing —
    // this at least reads as a running tally even before they know exactly what it counts.
    this.bigCatText = this.add
      .text(30, HEADER_TEXT_HEIGHT / 2, `🐆 ${this.stats.get().bigCatsCreated}`, {
        fontFamily: FONT_FAMILY,
        fontSize: '18px',
        color: '#3a2b22',
        fontStyle: 'bold',
        stroke: '#fdf6ec',
        strokeThickness: 4,
      })
      .setOrigin(0.5);

    // Collection Book button, top-right of the header. A drawn glyph (see uiKit's drawIconGlyph
    // doc comment for why this isn't a fully Phaser-interactive createIconButton) — the actual
    // tap handling stays in the single ordered pointerdown dispatcher below.
    this.collectionButtonBounds = { x: GAME_WIDTH - 30, y: HEADER_TEXT_HEIGHT / 2, radius: 22 };
    drawIconGlyph(this, this.collectionButtonBounds.x, this.collectionButtonBounds.y, 'book', {
      radius: this.collectionButtonBounds.radius,
      theme: 'light',
    });

    // Pause button — grouped with Collection Book on the "menu actions" side of the header,
    // leaving the Big Cats stat alone on the left. Unlike the Collection Book (a quick-glance
    // overlay that leaves the board running underneath), this one actually stops the simulation.
    this.pauseButtonBounds = { x: GAME_WIDTH - 30 - 55, y: HEADER_TEXT_HEIGHT / 2, radius: 22 };
    drawIconGlyph(this, this.pauseButtonBounds.x, this.pauseButtonBounds.y, 'pause', {
      radius: this.pauseButtonBounds.radius,
      theme: 'light',
    });

    // "NEXT" badge in the empty stretch between the Big Cats count and the title. In the header
    // (not the arena) on purpose: anything inside the arena sits in the drop lane and hides the
    // hovering cat when it's aimed that way. The hovering cat already shows what falls NOW; this
    // shows what falls after it, which is what lets a player plan a merge a drop ahead.
    const nextX = 92;
    const nextY = HEADER_TEXT_HEIGHT / 2 + 5;
    this.add
      .text(nextX, 6, 'NEXT', {
        fontFamily: UI_FONT_FAMILY,
        fontSize: '11px',
        color: '#3a2b22',
        fontStyle: '800',
        stroke: '#fdf6ec',
        strokeThickness: 3,
      })
      .setOrigin(0.5)
      .setDepth(51);
    this.nextPreviewRing = this.add.circle(nextX, nextY, 24, 0xfff6e8, 0.94).setStrokeStyle(3, 0xb8860b, 1).setDepth(50);
    this.nextPreviewImage = this.add.image(nextX, nextY, textureKeyForLevel(1)).setDepth(51);
  }

  private refreshBigCatText() {
    this.bigCatText.setText(`🐆 ${this.stats.get().bigCatsCreated}`);
  }

  /**
   * The bordered panel from the sketch: a yellow score section on top of a translucent arena
   * section. The arena fill is a soft tint rather than opaque gray so the world backdrop shows
   * through behind the falling cats — the "glass tank" look from the background reference.
   */
  private buildPanel() {
    const graphics = this.add.graphics();
    const radius = 16;
    const width = PANEL_RIGHT - PANEL_LEFT;

    // A soft shadow beneath the whole panel — separates it from the world backdrop behind it the
    // same way every other card/button in the app now does, instead of the panel just sitting
    // flush against the background with only its border to read as "in front."
    graphics.fillStyle(0x1a0f06, 0.22);
    graphics.fillRoundedRect(PANEL_LEFT, PANEL_TOP + 4, width, PANEL_BOTTOM - PANEL_TOP, radius);

    // Rounded outer corners, square where the score bar meets the arena — a flat seam there
    // reads as one continuous panel rather than a rounded rect sitting inside another. A vertical
    // gradient (not the old flat fill) plus a glossy top sheen match every button/panel elsewhere.
    graphics.fillGradientStyle(0xffe9a0, 0xffe9a0, 0xffbe3d, 0xffbe3d, 1);
    graphics.fillRoundedRect(PANEL_LEFT, PANEL_TOP, width, PANEL_DIVIDER_Y - PANEL_TOP, {
      tl: radius,
      tr: radius,
      bl: 0,
      br: 0,
    });
    graphics.fillStyle(0xffffff, 0.25);
    graphics.fillRoundedRect(PANEL_LEFT + 3, PANEL_TOP + 3, width - 6, (PANEL_DIVIDER_Y - PANEL_TOP) * 0.5, {
      tl: radius - 2,
      tr: radius - 2,
      bl: 0,
      br: 0,
    });

    // A light, low-alpha wash over the arena only (not the score bar, which is already opaque) —
    // the new hand-illustrated zone backgrounds are far busier/more detailed than the flat art
    // this panel was designed against, and cats were getting lost against them. A cream wash
    // (not a dark one) was chosen deliberately: every cat has a crisp black ink outline, which
    // reads clearly against a lightened backdrop regardless of the cat's own fur color, whereas a
    // dark wash only helped light-colored cats and made dark ones (Tabby, Lynx) blend in more.
    // Sits behind cats (depth -50, between the background's -100 and everything else's default 0)
    // but in front of the background image, softening it without hiding the scenery entirely.
    this.arenaWash = this.add
      .rectangle(PANEL_LEFT, CONTAINER_TOP, width, PANEL_BOTTOM - CONTAINER_TOP, 0xfff6e8, ARENA_WASH_ALPHA[this.currentZoneKey])
      .setOrigin(0, 0)
      .setDepth(-50);

    graphics.lineStyle(4, 0xb8860b, 1);
    graphics.strokeRoundedRect(PANEL_LEFT, PANEL_TOP, width, PANEL_BOTTOM - PANEL_TOP, radius);
    graphics.lineBetween(PANEL_LEFT, PANEL_DIVIDER_Y, PANEL_RIGHT, PANEL_DIVIDER_Y);
  }

  /**
   * Crossfades the world backdrop when `level` puts the player in a new zone (see worldZones.ts),
   * and queues that zone's once-per-run announcement banner. `willDiscoverThisMerge` lets the
   * caller warn us a cat-discovery banner/cinematic is about to fire from this same merge (e.g.
   * reaching level 9 is both a new zone AND a new Tiger) — the zone banner waits its turn instead
   * of rendering on top of it.
   */
  private updateWorldBackground(level: number, willDiscoverThisMerge: boolean) {
    const zone = zoneForLevel(level);
    if (zone.key === this.currentZoneKey) {
      return;
    }
    this.currentZoneKey = zone.key;
    if (this.arenaWash) {
      // fillAlpha, not alpha: the wash's strength is the rectangle's fill alpha (set when it was
      // built); tweening the object's own `alpha` multiplies with that and would make it FAINTER.
      this.tweens.add({ targets: this.arenaWash, fillAlpha: ARENA_WASH_ALPHA[zone.key], duration: 420, ease: 'Sine.easeInOut' });
    }
    if (zone.key === 'savannah') {
      this.tryUnlockAchievement('reach_savannah');
    }

    // Crossfades straight from the old zone's current frame to the new zone's frame 1 — no
    // fade-to-nothing-then-fade-in step, so the canvas's own background color never flashes
    // through. Defensively kills any in-flight frame-cycle or prior zone-change tween on these
    // two layers first: rapid merges can cross two zone boundaries close together.
    this.bgFrameTimer?.remove();
    this.tweens.killTweensOf(this.bgLayers);
    const outgoing = this.bgLayers[this.bgFrontLayerIdx];
    const incoming = this.bgLayers[1 - this.bgFrontLayerIdx];
    incoming.setTexture(backgroundFrameTextureKey(zone.key, 1)).setAlpha(0);
    this.tweens.add({ targets: outgoing, alpha: 0, duration: 420, ease: 'Sine.easeIn' });
    this.tweens.add({
      targets: incoming,
      alpha: 1,
      duration: 420,
      ease: 'Sine.easeOut',
      onComplete: () => {
        this.bgFrontLayerIdx = this.bgFrontLayerIdx === 0 ? 1 : 0;
        this.bgFrameIndex = 1;
        this.startBackgroundLoop();
      },
    });

    // A discovery banner holds ~2s, the Lion/Celestial/New Species cinematics ~2.3s — 2600ms
    // clears the longest of those with room to spare. Otherwise just let the merge burst settle.
    const delay = willDiscoverThisMerge ? 2600 : 400;
    this.time.delayedCall(delay, () => this.showZoneTransitionBanner(zone.key));
  }

  /**
   * Each zone backdrop is a 4-frame seamless loop (leaves sway, water flows, clouds drift —
   * subtle idle motion, not a full animation). The frame-to-frame differences are subtle by
   * design (it's meant to read as "alive," not as a slideshow), which means a hard `setTexture`
   * cut between them reads as a flicker instead of motion — so instead this dissolves
   * continuously from one frame into the next over the *entire* interval, rather than holding a
   * frame and then popping to the next. Restarted (not just left running) on every zone change so
   * a zone always opens on its own frame 1 instead of whatever frame index the previous zone
   * happened to stop on.
   */
  private startBackgroundLoop() {
    const FRAME_INTERVAL_MS = 1000;
    this.bgFrameTimer?.remove();
    this.bgFrameTimer = this.time.addEvent({
      delay: FRAME_INTERVAL_MS,
      loop: true,
      callback: () => this.crossfadeToNextBackgroundFrame(FRAME_INTERVAL_MS),
    });
  }

  private crossfadeToNextBackgroundFrame(durationMs: number) {
    const front = this.bgLayers[this.bgFrontLayerIdx];
    const back = this.bgLayers[1 - this.bgFrontLayerIdx];
    const nextFrame = (this.bgFrameIndex % BG_FRAME_COUNT) + 1;

    back.setTexture(backgroundFrameTextureKey(this.currentZoneKey, nextFrame)).setAlpha(0);
    this.tweens.add({ targets: front, alpha: 0, duration: durationMs, ease: 'Sine.easeInOut' });
    this.tweens.add({ targets: back, alpha: 1, duration: durationMs, ease: 'Sine.easeInOut' });

    this.bgFrameIndex = nextFrame;
    this.bgFrontLayerIdx = this.bgFrontLayerIdx === 0 ? 1 : 0;
  }

  /** Once-per-run "you've reached a new area" banner — home has none, it's the starting zone. */
  private showZoneTransitionBanner(zoneKey: WorldZoneKey) {
    const flavor = ZONE_TRANSITION_TEXT[zoneKey];
    if (!flavor) {
      return;
    }
    this.showCelebrationBanner({
      portraitEmoji: flavor.emoji,
      eyebrow: 'NEW AREA UNLOCKED',
      title: flavor.title,
      accentColor: 0xffd873,
      holdMs: 1400,
    });
  }

  update(_time: number, delta: number) {
    if (this.isGameOver || this.isPaused) {
      return;
    }
    // Zen Mode's whole point is no fail state — skip the check entirely rather than just
    // ignoring its game-over callback, so the warning text/sound/line-color-ramp never fire
    // misleadingly for a danger that can't actually end the run.
    if (this.mode !== 'zen') {
      this.dangerLine.update(delta, this.matter.world);
    }
    this.combo.update(delta);
    this.idleSystem.update(delta, this.matter.world);

    // Decay now runs continuously (not just once full), so the bar needs to visibly shrink every
    // frame it's draining, not just on the one instant it empties out.
    this.purrMeter.update(delta);
    this.refreshPurrBar();
  }

  /** Picks a level via the weighted spawn table plus an independent Golden Cat roll. */
  private rollLevel(): { level: number; isGolden: boolean } {
    const goldenChance = GOLDEN_CAT_CHANCE * (this.modifier?.goldenChanceMultiplier ?? 1);
    return {
      level: pickWeightedSpawnLevel(this.modifier?.spawnLevels, this.rng),
      isGolden: this.rng() < goldenChance,
    };
  }

  private refreshScoreText() {
    this.scoreValueText.setText(`SCORE ${this.score.score} (x${this.quests.scoreMultiplier.toFixed(1)})`);
    this.refreshTargetHud();
  }

  /** The HUD's right-side value: the friend's target in Challenge mode (🎯 not yet crossed, ✅
   * once challengeBeatenThisRun flips), or the plain personal best otherwise. Single source of
   * truth for bestValueText's text+color — called from refreshScoreText (every merge) so the two
   * states can never drift, and once more the moment challengeBeatenThisRun itself flips. */
  private refreshTargetHud() {
    if (this.targetScore === undefined) {
      this.bestValueText.setText(`BEST ${this.score.best}`);
      this.bestValueText.setColor('#3a2b22');
      return;
    }
    this.bestValueText.setText(`${this.challengeBeatenThisRun ? '✅' : '🎯'} TARGET ${this.targetScore}`);
    this.bestValueText.setColor(this.challengeBeatenThisRun ? '#5a9c3f' : '#b84a26');
  }

  /** Syncs the hovering arena preview to `dropLevel`/`dropIsGolden` — the cat about to be dropped. */
  /** Header badge showing the cat that will be hovering after this one. */
  private updateNextPreview() {
    if (!this.nextPreviewImage || !this.nextPreviewRing) {
      return;
    }
    this.nextPreviewImage.setTexture(textureKeyForLevel(this.nextLevel, this.cosmetics.getSelectedThemeId()));
    this.nextPreviewImage.setScale(40 / Math.max(this.nextPreviewImage.width, this.nextPreviewImage.height));
    // A Golden Cat gets a gold ring in the player's chosen glow color so "next is golden" reads
    // at a glance — the same cue the hovering cat's glow gives.
    this.nextPreviewRing.setStrokeStyle(
      this.nextIsGolden ? 4 : 3,
      this.nextIsGolden ? this.cosmetics.getSelectedColor() : 0xb8860b,
      1,
    );
  }

  private updateDropPreview() {
    this.dropPreviewImage.setTexture(textureKeyForLevel(this.dropLevel, this.cosmetics.getSelectedThemeId()));
    const radius = getCatData(this.dropLevel).radius;
    this.dropPreviewImage.setScale((radius * 2) / this.dropPreviewImage.height);
    this.dropPreviewGlow.setVisible(this.dropIsGolden);
    this.dropPreviewGlow.setDisplaySize(radius * 3.2, radius * 3.2);
    this.dropPreviewGlow.setTint(this.cosmetics.getSelectedColor());
  }

  /** Moves the hovering preview (+ its glow + aim guide) to a clamped x, following the pointer. */
  private updateDropPreviewPosition(x: number) {
    const radius = getCatData(this.dropLevel).radius;
    this.dropPreviewX = Phaser.Math.Clamp(x, CONTAINER_LEFT + radius, CONTAINER_RIGHT - radius);
    const y = CONTAINER_TOP + radius + 4;

    this.dropPreviewImage.setPosition(this.dropPreviewX, y);
    this.dropPreviewGlow.setPosition(this.dropPreviewX, y);

    // Short and faint rather than a full-height line down to the floor — just enough to read as
    // an aim hint without dominating the board.
    this.aimGuide.clear();
    this.aimGuide.lineStyle(1, 0x3a2b22, 0.12);
    const guideBottom = Math.min(CONTAINER_FLOOR, y + radius + 90);
    this.aimGuide.lineBetween(this.dropPreviewX, y + radius, this.dropPreviewX, guideBottom);
  }

  private refreshConsumablesHud() {
    if (this.catnipButton) this.catnipButton.setLabel(`x${this.store.catnip}`);
    if (this.laserButton) this.laserButton.setLabel(`x${this.store.laserPointer}`);
  }

  /**
   * Compact "📜 done/total" pill in the otherwise-empty middle of the score bar. This used to be a
   * 150x88 box with all three missions sitting inside the arena's top-left corner — directly in the
   * drop lane, so the hovering cat vanished behind it whenever it was aimed left. The score bar is
   * outside the arena, so nothing here can ever cover a cat; the per-mission progress lives in the
   * Pause screen and the Missions menu, and completions still announce themselves with a toast.
   */
  private buildMissionTracker() {
    const x = 262;
    const y = PANEL_TOP + 15;
    this.missionTrackerContainer = this.add.container(x, y);
    const bg = this.add.rectangle(0, 0, 80, 26, 0xfff8ee, 0.92).setStrokeStyle(2, 0xb8860b, 1);
    this.missionPillText = this.add
      .text(0, 0, '', {
        fontFamily: UI_FONT_FAMILY,
        fontSize: '17px',
        color: '#b84a26',
        fontStyle: '800',
      })
      .setOrigin(0.5);
    this.missionTrackerContainer.add([bg, this.missionPillText]);
    this.missionTrackerContainer.setDepth(100);
  }

  private refreshMissionTracker() {
    const text = this.missionPillText;
    // `active` is false once a Text has been destroyed (scene torn down by a restart) — setText()
    // on a destroyed Text throws, which once aborted create() and froze the Menu (see create()).
    if (!text || !text.active) {
      return;
    }
    const quests = this.quests.getTodaysQuests();
    const done = quests.filter((q) => q.completed).length;
    text.setText(`📜 ${done}/${quests.length}`);
    text.setColor(done === quests.length ? '#5a9c3f' : '#b84a26');
  }

  private useCatnip() {
    if (this.isGameOver || this.isPaused || this.store.catnip <= 0) return;
    if (this.lastDroppedCat && this.lastDroppedCat.active) {
      if (this.store.useCatnip()) {
        // Revert the drop. The cat that had been promoted to hovering goes back to being "next"
        // (the one queued behind it is discarded) so an undo doesn't eat a cat out of the queue.
        this.nextLevel = this.dropLevel;
        this.nextIsGolden = this.dropIsGolden;
        this.dropLevel = this.lastDroppedCat.level;
        this.dropIsGolden = this.lastDroppedCat.isGolden;
        this.updateDropPreview();
        this.updateNextPreview();
        this.lastDroppedCat.destroy();
        this.lastDroppedCat = null;
        this.canDrop = true; // reset cooldown if any
        this.refreshConsumablesHud();
        this.showToast('Undo! ⏪');
      }
    } else {
      this.showToast('Cannot undo now!');
    }
  }

  private useLaserPointer() {
    if (this.isGameOver || this.isPaused || this.store.laserPointer <= 0) return;
    if (this.isTargetingLaser) {
      // Cancel targeting
      this.isTargetingLaser = false;
      this.laserButton.container.setAlpha(1);
    } else {
      this.isTargetingLaser = true;
      this.laserButton.container.setAlpha(0.5);
      this.showToast('Tap a cat to zap! ⚡');
    }
  }

  /** Drops the currently-hovering cat at its aimed position, then rolls a fresh one to hover next. */
  private commitDrop() {
    if (!this.canDrop) {
      return;
    }

    const level = this.dropLevel;
    const isGolden = this.dropIsGolden;
    const radius = getCatData(level).radius;

    this.lastDroppedCat = new Cat(
      this.matter.world,
      this.dropPreviewX,
      CONTAINER_TOP + radius + 4,
      level,
      isGolden,
      this.cosmetics.getSelectedColor(),
      this.cosmetics.getSelectedThemeId(),
    );

    // The queued "next" cat becomes the hovering one and a fresh one is rolled behind it. Rolls are
    // still consumed from the seeded RNG strictly in order (r1, r2, r3...), so Daily/Challenge
    // runs deal exactly the same sequence of cats as before the preview existed.
    this.dropLevel = this.nextLevel;
    this.dropIsGolden = this.nextIsGolden;
    const upcoming = this.rollLevel();
    this.nextLevel = upcoming.level;
    this.nextIsGolden = upcoming.isGolden;
    this.updateDropPreview();
    this.updateNextPreview();
    this.updateDropPreviewPosition(this.dropPreviewX);

    this.canDrop = false;
    this.time.delayedCall(DROP_COOLDOWN_MS, () => {
      this.canDrop = true;
    });
  }

  /**
   * The Purr Meter track + fill, drawn as a thin bar at the bottom of the panel's score section.
   * A small "PURR" label to its left exists purely so a first-time player has any idea what this
   * bar even is — it wasn't labeled at all before. Hot pink so it actually stands out against the
   * yellow score bar, brightening further once ready.
   */
  private buildPurrBar(y: number) {
    this.purrBarY = y;
    const labelWidth = 34;
    this.purrBarLeft = PANEL_LEFT + 8 + labelWidth;
    this.purrBarWidth = PANEL_RIGHT - PANEL_LEFT - 16 - labelWidth;

    this.add
      .text(PANEL_LEFT + 8, y + PURR_BAR_HEIGHT / 2, 'PURR', {
        fontFamily: UI_FONT_FAMILY,
        fontSize: '9px',
        fontStyle: '800',
        color: '#8a6d4a',
      })
      .setOrigin(0, 0.5);

    this.purrBarTrack = this.add.graphics();
    this.purrBarTrack.fillStyle(0x5c3d2e, 0.35);
    this.purrBarTrack.fillRoundedRect(this.purrBarLeft, y, this.purrBarWidth, PURR_BAR_HEIGHT, PURR_BAR_HEIGHT / 2);

    // A pill (rounded-rect) fill rather than the old hard-edged rectangle bar — matches the same
    // rounded language as every button/panel elsewhere. Redrawn on refresh rather than resized
    // (Phaser Graphics has no cheap "just change the width" like a Rectangle does), which is fine
    // for one small shape updated a few times a second at most.
    this.purrBarFill = this.add.graphics();
  }

  private refreshPurrBar() {
    const fillColor = this.purrMeter.isReady ? 0xfff066 : 0xff4f9e;
    const width = Math.max(PURR_BAR_HEIGHT, this.purrBarWidth * this.purrMeter.percent);
    this.purrBarFill.clear();
    if (this.purrMeter.percent > 0) {
      // A soft glow behind the fill once ready, drawn first so the crisp fill sits on top of it —
      // reads as "charged and waiting," not just a color swap.
      if (this.purrMeter.isReady) {
        this.purrBarFill.fillStyle(0xfff066, 0.35);
        this.purrBarFill.fillRoundedRect(
          this.purrBarLeft - 2,
          this.purrBarY - 2,
          width + 4,
          PURR_BAR_HEIGHT + 4,
          PURR_BAR_HEIGHT / 2 + 2,
        );
      }
      this.purrBarFill.fillStyle(fillColor, 1);
      this.purrBarFill.fillRoundedRect(this.purrBarLeft, this.purrBarY, width, PURR_BAR_HEIGHT, PURR_BAR_HEIGHT / 2);
    }

    if (this.purrMeter.isReady) {
      if (!this.tweens.isTweening(this.purrBarFill)) {
        this.tweens.add({
          targets: this.purrBarFill,
          alpha: 0.55,
          duration: 260,
          yoyo: true,
          repeat: -1,
        });
      }
    } else {
      this.tweens.killTweensOf(this.purrBarFill);
      this.purrBarFill.setAlpha(1);
    }
  }

  private isPointOnPurrBar(x: number, y: number): boolean {
    // Padded well past the bar's drawn 8px height — a real fingertip needs a ~40px+ target, not a hairline.
    return (
      x >= PANEL_LEFT + 8 &&
      x <= PANEL_RIGHT - 8 &&
      y >= this.purrBarY - 16 &&
      y <= this.purrBarY + PURR_BAR_HEIGHT + 16
    );
  }

  private isPointOnCollectionButton(x: number, y: number): boolean {
    const { x: bx, y: by, radius } = this.collectionButtonBounds;
    return Phaser.Math.Distance.Between(x, y, bx, by) <= radius;
  }

  private isPointOnPauseButton(x: number, y: number): boolean {
    const { x: bx, y: by, radius } = this.pauseButtonBounds;
    return Phaser.Math.Distance.Between(x, y, bx, by) <= radius;
  }

  private openPause() {
    this.isPaused = true;
    this.matter.world.pause();
    this.resetMenuConfirm();

    const activeQuests = this.quests.getTodaysQuests();
    this.pauseQuestLabels.forEach((label, i) => {
      const q = activeQuests[i];
      if (q) {
        label.setText(`${q.icon} ${q.name}: ${q.progress}/${q.target}`);
      }
    });

    this.pauseContainer.setVisible(true);
    setContainerInteractive(this.pauseContainer, true);
    this.pushModalHistoryEntry();
    // Native banner — Pause is one of only two ad placements (the other is Game Over), both
    // natural breaks rather than mid-gameplay. No-ops entirely on web / Remove Ads / a failed
    // load, same non-throwing contract as every other MonetizationSystem call.
    void monetization.showBanner();
  }

  /** `fromBackButton` skips the history.back() call — popstate already consumed the entry, and
   * calling back() again here would eat the *next* one down the stack instead. */
  private closePause(fromBackButton = false) {
    this.isPaused = false;
    this.matter.world.resume();
    this.pauseContainer.setVisible(false);
    setContainerInteractive(this.pauseContainer, false);
    if (!fromBackButton) {
      this.consumeModalHistoryEntry();
    }
    void monetization.hideBanner();
  }

  private dismissOnboarding(fromBackButton = false) {
    this.onboarding.markSeen();
    this.onboardingContainer.setVisible(false);
    setContainerInteractive(this.onboardingContainer, false);
    if (!fromBackButton) {
      this.consumeModalHistoryEntry();
    }
  }

  /**
   * Android back button/gesture support. Once this runs inside a WebView (TWA/Capacitor) instead
   * of a browser tab, back has no browser chrome to fall into — with zero history entries of our
   * own, it would just exit the app immediately regardless of whether a modal is open, which is
   * jarring mid-pause or mid-Collection-Book. Pushing one dummy history entry per open modal (and
   * consuming it however the modal closes, whether via its own button or a back-press) means back
   * closes whatever's open first, and only exits once nothing is — the same as any native app's
   * modal-then-exit back stack, and it costs nothing in a plain browser tab either.
   */
  private pushModalHistoryEntry() {
    if (this.modalHistoryDepth === 0) {
      window.history.pushState({ catAstropheModal: true }, '');
    }
    this.modalHistoryDepth += 1;
  }

  private consumeModalHistoryEntry() {
    if (this.modalHistoryDepth === 0) {
      return;
    }
    this.modalHistoryDepth -= 1;
    if (this.modalHistoryDepth === 0) {
      window.history.back();
    }
  }

  private handleBackButton = () => {
    // This scene stays alive (Phaser reuses it across restart()/scene.start() elsewhere) even
    // once Menu is showing instead — without this guard, a back-press on the menu would also run
    // GameScene's checks, harmlessly but pointlessly since nothing here is visible from Menu.
    if (!this.scene.isActive()) {
      return;
    }
    if (this.onboardingContainer?.visible) {
      this.dismissOnboarding(true);
    } else if (this.pauseContainer?.visible) {
      this.closePause(true);
    } else if (this.collectionBookContainer?.visible) {
      this.closeCollectionBook(true);
    } else if (this.reviveOfferContainer?.visible) {
      this.declineRevive(true);
    }
    this.modalHistoryDepth = 0;
  };

  private toggleMusicMuted() {
    const nextMuted = !this.settings.musicMuted;
    this.settings.setMusicMuted(nextMuted);
    setMusicMuted(nextMuted);
    this.setMusicButtonLabel(nextMuted ? '🔇 Music: Off' : '🎵 Music: On');
  }

  private toggleSfxMuted() {
    const nextMuted = !this.settings.sfxMuted;
    this.settings.setSfxMuted(nextMuted);
    this.audio.setSfxMuted(nextMuted);
    this.setSfxButtonLabel(nextMuted ? '🔇 SFX: Off' : '🔊 SFX: On');
  }

  private toggleHaptics() {
    const nextEnabled = !this.settings.hapticsEnabled;
    this.settings.setHapticsEnabled(nextEnabled);
    this.setHapticsButtonLabel(nextEnabled ? '📳 Haptics: On' : '📴 Haptics: Off');
  }

  /**
   * Pause overlay: Resume / Music / SFX / Haptics toggles / Restart (same mode) / Menu. Physics
   * is genuinely stopped here (this.matter.world.pause()), unlike the Collection Book overlay
   * which leaves the board running underneath — pausing mid-drop is the one place a player can
   * actually step away without the board filling up while they're gone.
   *
   * The single Sound toggle used to live here; it's now three independent ones (Music/SFX/
   * Haptics — a player muting the ambient loop shouldn't also lose merge sounds or vice versa),
   * so the panel grew to fit them — same 65px bottom margin the original design used, just
   * applied after three rows instead of one.
   */
  private buildPauseOverlay(): Phaser.GameObjects.Container {
    const centerX = GAME_WIDTH / 2;
    const centerY = GAME_HEIGHT / 2;
    const overlayBg = this.add.rectangle(0, 0, GAME_WIDTH, GAME_HEIGHT, 0x1a1410, 0.85).setOrigin(0, 0);
    // Panel is centered on the content (title..last mission line), not on the screen: it was 660 tall
    // and centered on centerY while the content only spans ~480px starting near the top, which left
    // ~180px of dead space above the title and pushed the last mission line off the bottom edge.
    const panel = createPanel(this, centerX, centerY + 35, 300, 550, { radius: 28 });

    const title = this.add
      .text(centerX, centerY - 200, '⏸ Paused', {
        fontFamily: FONT_FAMILY,
        fontSize: '28px',
        fontStyle: '800',
        color: '#3a2b22',
      })
      .setOrigin(0.5);

    const resume = createButton(this, centerX, centerY - 120, '▶  Resume', THEME.primary, {
      minWidth: 220,
      onTap: () => this.closePause(),
    });
    const musicBtn = createButton(
      this,
      centerX,
      centerY - 55,
      this.settings.musicMuted ? '🔇 Music: Off' : '🎵 Music: On',
      THEME.info,
      { fontSize: 17, minWidth: 220, onTap: () => this.toggleMusicMuted() },
    );
    this.setMusicButtonLabel = musicBtn.setLabel;
    const sfxBtn = createButton(
      this,
      centerX,
      centerY,
      this.settings.sfxMuted ? '🔇 SFX: Off' : '🔊 SFX: On',
      THEME.info,
      { fontSize: 17, minWidth: 220, onTap: () => this.toggleSfxMuted() },
    );
    this.setSfxButtonLabel = sfxBtn.setLabel;
    const hapticsBtn = createButton(
      this,
      centerX,
      centerY + 55,
      this.settings.hapticsEnabled ? '📳 Haptics: On' : '📴 Haptics: Off',
      THEME.info,
      { fontSize: 17, minWidth: 220, onTap: () => this.toggleHaptics() },
    );
    this.setHapticsButtonLabel = hapticsBtn.setLabel;
    const restart = createButton(this, centerX, centerY + 110, '↻  Restart', THEME.gold, {
      minWidth: 220,
      onTap: () => {
        this.closePause();
        this.scene.restart(this.restartData());
      },
    });
    // Leaving to the Menu throws the run away, and it used to do that on a single stray tap. Two-tap
    // confirm (first tap arms it and says so, second within 2.5s leaves) instead of a whole extra
    // dialog — and skipped entirely on an empty board, where there's nothing to lose.
    let menuConfirmArmed = false;
    let menuConfirmTimer: Phaser.Time.TimerEvent | undefined;
    const menu = createButton(this, centerX, centerY + 165, '🏠  Menu', THEME.calm, {
      minWidth: 220,
      onTap: () => {
        if (this.score.score <= 0 || menuConfirmArmed) {
          this.closePause();
          this.scene.start('Menu');
          return;
        }
        menuConfirmArmed = true;
        menu.setLabel('⚠  Tap again to leave');
        menuConfirmTimer = this.time.delayedCall(2500, () => this.resetMenuConfirm());
      },
    });
    this.resetMenuConfirm = () => {
      menuConfirmArmed = false;
      menuConfirmTimer?.remove(false);
      menu.setLabel('🏠  Menu');
    };

    const activeQuests = this.quests.getTodaysQuests();
    const questsTitle = this.add.text(centerX, centerY + 215, '📜 Active Missions', {
      fontFamily: FONT_FAMILY,
      fontSize: '18px',
      color: '#b84a26',
      fontStyle: 'bold'
    }).setOrigin(0.5);

    const questLabels: Phaser.GameObjects.Text[] = [];
    activeQuests.forEach((q, i) => {
      const label = this.add.text(centerX, centerY + 240 + (i * 20), `${q.icon} ${q.name}: ${q.progress}/${q.target}`, {
        fontFamily: UI_FONT_FAMILY,
        fontSize: '14px',
        color: '#3a2b22'
      }).setOrigin(0.5);
      questLabels.push(label);
    });

    this.pauseQuestLabels = questLabels;

    const container = this.add.container(0, 0, [
      overlayBg,
      panel,
      title,
      resume.container,
      musicBtn.container,
      sfxBtn.container,
      hapticsBtn.container,
      restart.container,
      menu.container,
      questsTitle,
      ...questLabels,
    ]);
    container.setDepth(1000);
    container.setVisible(false);
    return container;
  }

  /**
   * First-launch tips — shown once, ever (OnboardingSystem), before the board has a chance to
   * fill up on someone who's never played a merge game like this before. Four one-line
   * callouts on a single card rather than a multi-step wizard: simpler to build correctly and
   * just as fast to read.
   */
  private buildOnboardingOverlay(): Phaser.GameObjects.Container {
    const centerX = GAME_WIDTH / 2;
    const centerY = GAME_HEIGHT / 2;
    const overlayBg = this.add.rectangle(0, 0, GAME_WIDTH, GAME_HEIGHT, 0x1a1410, 0.85).setOrigin(0, 0);
    const panel = createPanel(this, centerX, centerY, 320, 400, { radius: 28 });

    const title = this.add
      .text(centerX, centerY - 160, '🐾 How to Play', {
        fontFamily: FONT_FAMILY,
        fontSize: '24px',
        fontStyle: '800',
        color: '#3a2b22',
      })
      .setOrigin(0.5);

    const tips = [
      '🐱  Drag to aim, tap to drop a cat',
      '🔗  Two of the same cat merge into the next one up',
      '⚠️  Don’t let cats pile up above the danger line',
      '💖  Fill the Purr Meter for a free Yarn Ball',
    ];
    const tipTexts = tips.map((tip, i) =>
      this.add
        .text(centerX, centerY - 90 + i * 44, tip, {
          fontFamily: UI_FONT_FAMILY,
          fontSize: '15px',
          color: '#3a2b22',
          align: 'center',
          wordWrap: { width: 270 },
        })
        .setOrigin(0.5),
    );

    const gotItButton = createButton(this, centerX, centerY + 155, "Let's go!", THEME.primary, {
      minWidth: 180,
      onTap: () => this.dismissOnboarding(),
    });

    const container = this.add.container(0, 0, [overlayBg, panel, title, ...tipTexts, gotItButton.container]);
    container.setDepth(1000);
    container.setVisible(false);
    return container;
  }

  /**
   * The Collection Book: a tabbed overlay — Cats (grid, silhouetted until first discovered),
   * Stats (lifetime totals + achievement checklist), and Style (golden-glow color picker, gated
   * behind Crown count). Screen space is too tight on a phone to show all three at once.
   */
  private buildCollectionBookOverlay(): Phaser.GameObjects.Container {
    const overlayBg = this.add.rectangle(0, 0, GAME_WIDTH, GAME_HEIGHT, 0x1a1410, 0.97).setOrigin(0, 0);

    // A gradient header strip (same trick as the HUD score bar) rather than the title/tabs
    // floating directly on the flat dark backdrop — gives the book a real "cover" to open past.
    const header = this.add.graphics();
    header.fillGradientStyle(0x4a3626, 0x4a3626, 0x2b2018, 0x2b2018, 1);
    header.fillRect(0, 0, GAME_WIDTH, 96);
    header.fillStyle(0x000000, 0.25);
    header.fillRect(0, 92, GAME_WIDTH, 4);

    const title = this.add
      .text(GAME_WIDTH / 2, 32, '📖 Cat-astrophe', {
        fontFamily: FONT_FAMILY,
        fontSize: '20px',
        color: '#fdf6ec',
        fontStyle: 'bold',
      })
      .setOrigin(0.5);

    const tabDefs: { key: CollectionBookTab; label: string }[] = [
      { key: 'cats', label: '🐱 Cats' },
      { key: 'quests', label: '🎯 Quests' },
      { key: 'stats', label: '📊 Stats' },
      { key: 'style', label: '✨ Style' },
    ];
    const tabX = [GAME_WIDTH * 0.13, GAME_WIDTH * 0.39, GAME_WIDTH * 0.64, GAME_WIDTH * 0.88];
    const tabChildren: Phaser.GameObjects.GameObject[] = [];
    this.collectionTabButtons = tabDefs.map((def, i) => {
      const text = this.add
        .text(tabX[i], 70, def.label, {
          fontFamily: UI_FONT_FAMILY,
          fontSize: '14px',
          color: '#c9bdae',
          fontStyle: '700',
        })
        .setOrigin(0.5);
      const pill = this.add.graphics();
      pill.setPosition(tabX[i], 70);
      const pillW = text.width + 22;
      const pillH = 30;
      tabChildren.push(pill, text); // pill first so it renders behind its own label
      return { key: def.key, text, pill, pillW, pillH };
    });

    this.catsTabContainer = this.buildCatsTab();
    this.questsTabContainer = this.buildQuestsTab();
    this.statsTabContainer = this.buildStatsTab();
    this.styleTabContainer = this.buildStyleTab();

    const closeHint = this.add
      .text(GAME_WIDTH / 2, GAME_HEIGHT - 24, 'Tap anywhere else to close', {
        fontFamily: UI_FONT_FAMILY,
        fontSize: '14px',
        color: '#c9bdae',
      })
      .setOrigin(0.5);

    // A real close button, not just the "tap anywhere else" hint below — matches how every other
    // overlay in the app dismisses now (a top-right corner X).
    const closeIcon = createIconButton(this, GAME_WIDTH - 28, 32, 'close', {
      radius: 16,
      theme: 'light',
      onTap: () => this.closeCollectionBook(),
    });

    const container = this.add.container(0, 0, [
      overlayBg,
      header,
      title,
      closeIcon.container,
      ...tabChildren,
      this.catsTabContainer,
      this.questsTabContainer,
      this.statsTabContainer,
      this.styleTabContainer,
      closeHint,
    ]);
    container.setDepth(1050);
    container.setVisible(false);
    return container;
  }

  private buildCatsTab(): Phaser.GameObjects.Container {
    // 3 columns (13 cats needs 5 rows either way — 2 columns would need 5 rows at a much taller
    // cell height that no longer fits the tab; 3 columns keeps the same row count as the old
    // 10-cat/2-column grid did, just a little narrower per cell).
    const colX = [GAME_WIDTH * 0.2, GAME_WIDTH * 0.5, GAME_WIDTH * 0.8];
    const gridTop = 128;
    const rowHeight = 138;
    const cellImageHeight = COLLECTION_CELL_IMAGE_HEIGHT;

    const children: Phaser.GameObjects.GameObject[] = [];
    this.collectionCells = [];
    for (const cat of CAT_LEVELS) {
      const row = Math.floor((cat.level - 1) / 3);
      const col = (cat.level - 1) % 3;
      const x = colX[col];
      const y = gridTop + row * rowHeight;

      // A rarity-tinted card behind each slot — reads at a glance even before a cat is
      // discovered, the same way a real collection game color-codes an empty slot by rarity
      // rather than leaving it as a plain gray blank.
      const cardColor = tierColor(cat.tier);
      const card = this.add.graphics();
      card.fillStyle(0xfff6e8, 0.06);
      card.fillRoundedRect(x - 56, y - 32, 112, 96, 14);
      card.lineStyle(2, cardColor, 0.7);
      card.strokeRoundedRect(x - 56, y - 32, 112, 96, 14);
      children.push(card);

      const image = this.add.image(x, y, silhouetteTextureKeyForLevel(cat.level));
      const name = this.add
        .text(x, y + cellImageHeight * 0.68, '???', {
          fontFamily: UI_FONT_FAMILY,
          fontSize: '12px',
          fontStyle: '700',
          color: '#fdf6ec',
        })
        .setOrigin(0.5);
      const tier = this.add
        .text(x, y + cellImageHeight * 0.68 + 14, '', {
          fontFamily: UI_FONT_FAMILY,
          fontSize: '10px',
          fontStyle: '700',
          color: `#${cardColor.toString(16).padStart(6, '0')}`,
        })
        .setOrigin(0.5);

      this.collectionCells.push({ level: cat.level, image, name, tier });
      children.push(image, name, tier);
    }

    return this.add.container(0, 0, children);
  }

  /** Today's 3 quests (see QuestSystem — same content for the whole day, built once here; only
   * the progress/completed line is refreshed live, in openCollectionBook()). Every quest's
   * fulfillment path is identical in this game — there's no separate mini-activity per quest to
   * route to, progress just happens from normal play — so rather than a per-row "Go!" button that
   * would do the same thing three times over, there's one clear CTA at the bottom that closes the
   * book and drops the player straight back into the board where all of them actually progress. */
  private buildQuestsTab(): Phaser.GameObjects.Container {
    const intro = this.add
      .text(GAME_WIDTH / 2, 116, "Today's Quests — resets at midnight", {
        fontFamily: UI_FONT_FAMILY,
        fontSize: '14px',
        color: '#c9bdae',
      })
      .setOrigin(0.5);

    const children: Phaser.GameObjects.GameObject[] = [intro];
    const todaysQuests = this.quests.getTodaysQuests();
    const rowTop = 176;
    const rowHeight = 116;

    todaysQuests.forEach((quest, i) => {
      const y = rowTop + i * rowHeight;

      const rowCard = this.add.graphics();
      rowCard.fillStyle(0xfff6e8, i % 2 === 0 ? 0.07 : 0.03);
      rowCard.fillRoundedRect(20, y - 46, GAME_WIDTH - 40, 92, 16);
      rowCard.setName(`quest-card-${quest.id}`);

      const iconBg = this.add.circle(40, y - 10, 19, 0xfff6e8, 0.1);
      const icon = this.add.text(40, y - 10, quest.icon, { fontSize: '20px' }).setOrigin(0.5);
      const name = this.add
        .text(68, y - 30, quest.name, {
          fontFamily: UI_FONT_FAMILY,
          fontSize: '16px',
          color: '#fdf6ec',
          fontStyle: 'bold',
        })
        .setOrigin(0, 0.5);
      const desc = this.add
        .text(68, y - 8, quest.description, {
          fontFamily: UI_FONT_FAMILY,
          fontSize: '12px',
          color: '#c9bdae',
        })
        .setOrigin(0, 0.5);
      const progress = this.add.text(68, y + 16, '', {
        fontFamily: UI_FONT_FAMILY,
        fontSize: '13px',
        fontStyle: '700',
        color: '#ffd873',
      });
      progress.setOrigin(0, 0.5);
      progress.setName(`quest-progress-${quest.id}`);

      children.push(rowCard, iconBg, icon, name, desc, progress);
    });

    const goButton = createButton(this, GAME_WIDTH / 2, rowTop + todaysQuests.length * rowHeight + 30, '▶  Let\'s Go!', THEME.primary, {
      minWidth: 200,
      onTap: () => this.closeCollectionBook(),
    });
    children.push(goButton.container);

    return this.add.container(0, 0, children);
  }

  /** Lifetime totals up top, then a scrollable-free checklist of every achievement (locked ones dimmed, name/desc still shown). */
  private buildStatsTab(): Phaser.GameObjects.Container {
    const summaryCard = this.add.graphics();
    summaryCard.fillStyle(0xfff6e8, 0.07);
    summaryCard.fillRoundedRect(20, 96, GAME_WIDTH - 40, 56, 14);

    const summary = this.add.text(GAME_WIDTH / 2, 124, '', {
      fontFamily: UI_FONT_FAMILY,
      fontSize: '13px',
      color: '#fdf6ec',
      align: 'center',
      lineSpacing: 6,
    });
    summary.setOrigin(0.5);
    summary.setName('statsSummary');

    const children: Phaser.GameObjects.GameObject[] = [summaryCard, summary];
    const rowTop = 190;
    const rowHeight = 58;

    for (let i = 0; i < ACHIEVEMENTS.length; i++) {
      const achievement = ACHIEVEMENTS[i];
      const y = rowTop + i * rowHeight;

      const rowCard = this.add.graphics();
      rowCard.fillStyle(0xfff6e8, i % 2 === 0 ? 0.07 : 0.03);
      rowCard.fillRoundedRect(20, y - 24, GAME_WIDTH - 40, 48, 12);
      rowCard.setName(`ach-card-${achievement.id}`);

      const iconBg = this.add.circle(38, y, 17, 0xfff6e8, 0.1);
      const icon = this.add.text(38, y, achievement.icon, { fontSize: '19px' }).setOrigin(0.5);
      const name = this.add
        .text(64, y - 11, achievement.name, {
          fontFamily: UI_FONT_FAMILY,
          fontSize: '15px',
          color: '#fdf6ec',
          fontStyle: 'bold',
        })
        .setOrigin(0, 0.5);
      const desc = this.add
        .text(64, y + 11, achievement.description, {
          fontFamily: UI_FONT_FAMILY,
          fontSize: '12px',
          color: '#c9bdae',
        })
        .setOrigin(0, 0.5);

      icon.setName(`ach-icon-${achievement.id}`);
      name.setName(`ach-name-${achievement.id}`);
      desc.setName(`ach-desc-${achievement.id}`);
      children.push(rowCard, iconBg, icon, name, desc);
    }

    return this.add.container(0, 0, children);
  }

  /** Golden-glow color swatches, gated behind lifetime Crown count — tap an unlocked one to select it. */
  private buildStyleTab(): Phaser.GameObjects.Container {
    const intro = this.add
      .text(GAME_WIDTH / 2, 92, 'Pick your Golden Cat glow color', {
        fontFamily: UI_FONT_FAMILY,
        fontSize: '14px',
        color: '#c9bdae',
      })
      .setOrigin(0.5);

    // Visible while shopping so "or 🐟 N" on a locked row is an actual decision, not a guess at
    // whether the balance covers it.
    const fishBalance = this.add
      .text(GAME_WIDTH / 2, 116, '', {
        fontFamily: UI_FONT_FAMILY,
        fontSize: '13px',
        fontStyle: '700',
        color: '#ffd873',
      })
      .setOrigin(0.5);
    fishBalance.setName('style-fish-balance');

    const children: Phaser.GameObjects.GameObject[] = [intro, fishBalance];
    const rowTop = 162;
    const rowHeight = 68;
    this.cosmeticSwatchBounds = [];

    for (let i = 0; i < COSMETIC_OPTIONS.length; i++) {
      const option = COSMETIC_OPTIONS[i];
      const y = rowTop + i * rowHeight;
      const cx = 56;

      const rowCard = this.add.graphics();
      rowCard.fillStyle(0xfff6e8, i % 2 === 0 ? 0.07 : 0.03);
      rowCard.fillRoundedRect(20, y - 28, GAME_WIDTH - 40, 56, 14);

      const circle = this.add.circle(cx, y, 22, option.color, 1).setStrokeStyle(2, 0xfdf6ec, 0.4);
      const name = this.add
        .text(cx + 40, y - 11, option.name, {
          fontFamily: UI_FONT_FAMILY,
          fontSize: '15px',
          color: '#fdf6ec',
          fontStyle: 'bold',
        })
        .setOrigin(0, 0.5);
      const status = this.add
        .text(cx + 40, y + 11, '', {
          fontFamily: UI_FONT_FAMILY,
          fontSize: '12px',
          color: '#c9bdae',
        })
        .setOrigin(0, 0.5);

      circle.setName(`style-circle-${option.id}`);
      name.setName(`style-name-${option.id}`);
      status.setName(`style-status-${option.id}`);
      this.cosmeticSwatchBounds.push({ id: option.id, x: cx, y, radius: 26 });
      children.push(rowCard, circle, name, status);
    }

    // Full art reskins (Robot/Pirate/8-bit, etc.) — a second, independent row list below the glow
    // colors above. Empty (see THEME_OPTIONS's own doc comment) until real theme art exists —
    // guarded on length rather than always drawing the header, so an empty roster shows nothing
    // at all here instead of a "Cat Themes" label with nothing under it (a dangling section header
    // reads as unfinished, exactly what we're trying to avoid ahead of Play Store review). The
    // plumbing is otherwise ready the moment an entry is added; nothing else in this method needs
    // to change.
    this.themeSwatchBounds = [];
    if (THEME_OPTIONS.length > 0) {
      const themeIntroY = rowTop + COSMETIC_OPTIONS.length * rowHeight + 14;
      const themeIntro = this.add
        .text(GAME_WIDTH / 2, themeIntroY, 'Cat Themes', {
          fontFamily: UI_FONT_FAMILY,
          fontSize: '14px',
          color: '#c9bdae',
        })
        .setOrigin(0.5);
      children.push(themeIntro);

      const themeRowTop = themeIntroY + 30;

      for (let i = 0; i < THEME_OPTIONS.length; i++) {
        const option = THEME_OPTIONS[i];
        const y = themeRowTop + i * rowHeight;
        const cx = 56;

        const rowCard = this.add.graphics();
        rowCard.fillStyle(0xfff6e8, i % 2 === 0 ? 0.07 : 0.03);
        rowCard.fillRoundedRect(20, y - 28, GAME_WIDTH - 40, 56, 14);

        const swatch = this.add.circle(cx, y, 22, 0x3a2b22, 0.5).setStrokeStyle(2, 0xfdf6ec, 0.4);
        const icon = this.add.text(cx, y, option.icon, { fontSize: '20px' }).setOrigin(0.5);
        const name = this.add
          .text(cx + 40, y - 11, option.name, {
            fontFamily: UI_FONT_FAMILY,
            fontSize: '15px',
            color: '#fdf6ec',
            fontStyle: 'bold',
          })
          .setOrigin(0, 0.5);
        const status = this.add
          .text(cx + 40, y + 11, '', {
            fontFamily: UI_FONT_FAMILY,
            fontSize: '12px',
            color: '#c9bdae',
          })
          .setOrigin(0, 0.5);

        swatch.setName(`style-theme-circle-${option.id}`);
        name.setName(`style-theme-name-${option.id}`);
        status.setName(`style-theme-status-${option.id}`);
        this.themeSwatchBounds.push({ id: option.id, x: cx, y, radius: 26 });
        children.push(rowCard, swatch, icon, name, status);
      }
    }

    return this.add.container(0, 0, children);
  }

  /** Refreshes all three tabs against current save data, shows the requested one, then shows the book. */
  private openCollectionBook() {
    for (const cell of this.collectionCells) {
      const discovered = this.collection.isDiscovered(cell.level);

      const theme = this.cosmetics.getSelectedThemeId();
      cell.image.setTexture(
        discovered ? textureKeyForLevel(cell.level, theme) : silhouetteTextureKeyForLevel(cell.level, theme),
      );
      cell.image.setScale(COLLECTION_CELL_IMAGE_HEIGHT / cell.image.height);
      cell.name.setText(discovered ? getCatData(cell.level).name : '???');
      cell.tier.setText(discovered ? getCatData(cell.level).tier : '');
    }

    const s = this.stats.get();
    const summary = this.statsTabContainer.getByName('statsSummary') as Phaser.GameObjects.Text | null;
    summary?.setText(
      `Games Played: ${s.gamesPlayed}    Cats Merged: ${s.totalCatsMerged}\n` +
        `Biggest Combo: x${s.biggestCombo}    Big Cats Merged: ${s.bigCatsCreated}`,
    );
    for (const achievement of ACHIEVEMENTS) {
      const unlocked = this.achievements.isUnlocked(achievement.id);
      const icon = this.statsTabContainer.getByName(`ach-icon-${achievement.id}`) as Phaser.GameObjects.Text | null;
      const name = this.statsTabContainer.getByName(`ach-name-${achievement.id}`) as Phaser.GameObjects.Text | null;
      const desc = this.statsTabContainer.getByName(`ach-desc-${achievement.id}`) as Phaser.GameObjects.Text | null;
      const alpha = unlocked ? 1 : 0.35;
      icon?.setAlpha(alpha);
      name?.setAlpha(alpha);
      desc?.setAlpha(alpha);
      icon?.setText(unlocked ? achievement.icon : '🔒');
    }

    this.refreshStyleTab();

    for (const quest of this.quests.getTodaysQuests()) {
      const progress = this.questsTabContainer.getByName(`quest-progress-${quest.id}`) as Phaser.GameObjects.Text | null;
      if (quest.completed) {
        progress?.setText(`✅ +${quest.rewardFish} 🐟 earned`);
        progress?.setColor('#5a9c3f');
      } else {
        progress?.setText(`${quest.progress} / ${quest.target}`);
        progress?.setColor('#ffd873');
      }
    }

    this.setCollectionBookTab('cats');
    this.collectionBookContainer.setVisible(true);
    setContainerInteractive(this.collectionBookContainer, true);
    this.pushModalHistoryEntry();
  }

  private closeCollectionBook(fromBackButton = false) {
    this.collectionBookContainer.setVisible(false);
    setContainerInteractive(this.collectionBookContainer, false);
    // The drop preview's golden glow reflects whatever cosmetic is now selected.
    this.updateDropPreview();
    if (!fromBackButton) {
      this.consumeModalHistoryEntry();
    }
  }

  private setCollectionBookTab(tab: CollectionBookTab) {
    this.collectionBookTab = tab;
    this.catsTabContainer.setVisible(tab === 'cats');
    this.questsTabContainer.setVisible(tab === 'quests');
    this.statsTabContainer.setVisible(tab === 'stats');
    this.styleTabContainer.setVisible(tab === 'style');
    for (const button of this.collectionTabButtons) {
      const active = button.key === tab;
      button.text.setColor(active ? '#3a2b22' : '#c9bdae');
      button.pill.clear();
      if (active) {
        button.pill.fillGradientStyle(0xffe9a8, 0xffe9a8, 0xffbe3d, 0xffbe3d, 1);
        button.pill.fillRoundedRect(-button.pillW / 2, -button.pillH / 2, button.pillW, button.pillH, button.pillH / 2);
      } else {
        button.pill.fillStyle(0xfff6e8, 0.08);
        button.pill.fillRoundedRect(-button.pillW / 2, -button.pillH / 2, button.pillW, button.pillH, button.pillH / 2);
      }
    }
  }

  /** Hit-tests the three tab labels with a generous vertical pad — a text object's own bounds are too tight for a fingertip. */
  private hitTestCollectionTab(x: number, y: number): CollectionBookTab | null {
    for (const button of this.collectionTabButtons) {
      const b = button.text.getBounds();
      if (x >= b.x - 12 && x <= b.x + b.width + 12 && y >= b.y - 14 && y <= b.y + b.height + 14) {
        return button.key;
      }
    }
    return null;
  }

  private hitTestCosmeticSwatch(x: number, y: number): string | null {
    for (const swatch of this.cosmeticSwatchBounds) {
      if (Phaser.Math.Distance.Between(x, y, swatch.x, swatch.y) <= swatch.radius) {
        return swatch.id;
      }
    }
    return null;
  }

  private hitTestThemeSwatch(x: number, y: number): string | null {
    for (const swatch of this.themeSwatchBounds) {
      if (Phaser.Math.Distance.Between(x, y, swatch.x, swatch.y) <= swatch.radius) {
        return swatch.id;
      }
    }
    return null;
  }

  /**
   * Selects a cosmetic if already unlocked; if it's locked, spends Fish to unlock it on the spot
   * instead of silently no-opping — the first real purchase Fish can make besides a Revive. A tap
   * on a locked-but-unaffordable swatch gets an explicit "not enough" toast rather than nothing
   * happening with no explanation.
   */
  private selectCosmetic(id: string) {
    const bigCats = this.stats.get().bigCatsCreated;
    const option = COSMETIC_OPTIONS.find((o) => o.id === id);
    if (!option) {
      return;
    }

    if (!this.cosmetics.isUnlocked(id, bigCats)) {
      if (option.unlockFish <= 0 || !this.currency.spend(option.unlockFish)) {
        this.showToast(`Not enough 🐟 — need ${option.unlockFish}, you have ${this.currency.balance}`);
        return;
      }
      this.cosmetics.markPurchased(id);
      this.vibrate([15, 25, 15]);
    }

    this.cosmetics.select(id, bigCats);
    this.refreshStyleTab();
  }

  /** Same shape as selectCosmetic, plus one extra step: an unlocked-but-never-equipped theme's
   * art may not be in the texture manager yet, so this awaits ThemeLoader before actually
   * switching the selection over — see loadTheme's own doc comment for why that fetch is lazy
   * (per-theme, on first equip) rather than bundled into BootScene's default-theme preload. */
  private async selectTheme(id: string) {
    const option = THEME_OPTIONS.find((o) => o.id === id);
    if (!option) {
      return;
    }

    if (!this.cosmetics.isThemeUnlocked(id)) {
      if (option.unlockFish <= 0 || !this.currency.spend(option.unlockFish)) {
        this.showToast(`Not enough 🐟 — need ${option.unlockFish}, you have ${this.currency.balance}`);
        return;
      }
      this.cosmetics.markThemePurchased(id);
      this.vibrate([15, 25, 15]);
    }

    await loadTheme(this, id);
    this.cosmetics.selectTheme(id);
    this.refreshStyleTab();
    // The hovering drop preview should reflect the newly equipped theme immediately, not just on
    // the next drop.
    this.updateDropPreview();
  }

  /** Redraws every Style tab row against current unlock/purchase/selection state — shared by the
   * book's initial open and by selectCosmetic after a purchase or selection. */
  private refreshStyleTab() {
    const bigCats = this.stats.get().bigCatsCreated;
    const fishBalance = this.styleTabContainer.getByName('style-fish-balance') as Phaser.GameObjects.Text | null;
    fishBalance?.setText(`🐟 ${this.currency.balance} available`);
    for (const option of COSMETIC_OPTIONS) {
      const unlocked = this.cosmetics.isUnlocked(option.id, bigCats);
      const selected = this.cosmetics.getSelectedId() === option.id;
      const circle = this.styleTabContainer.getByName(`style-circle-${option.id}`) as Phaser.GameObjects.Arc | null;
      const name = this.styleTabContainer.getByName(`style-name-${option.id}`) as Phaser.GameObjects.Text | null;
      const status = this.styleTabContainer.getByName(`style-status-${option.id}`) as Phaser.GameObjects.Text | null;
      circle?.setAlpha(unlocked ? 1 : 0.3);
      circle?.setStrokeStyle(selected ? 3 : 2, selected ? 0xffffff : 0xfdf6ec, selected ? 1 : 0.4);
      name?.setAlpha(unlocked ? 1 : 0.4);
      const statusText = selected
        ? 'Selected'
        : unlocked
          ? 'Tap to select'
          : `🔒 Need ${option.unlockBigCats} 🐆 or 🐟 ${option.unlockFish}`;
      status?.setText(statusText);
    }
    for (const option of THEME_OPTIONS) {
      const unlocked = this.cosmetics.isThemeUnlocked(option.id);
      const selected = this.cosmetics.getSelectedThemeId() === option.id;
      const circle = this.styleTabContainer.getByName(
        `style-theme-circle-${option.id}`,
      ) as Phaser.GameObjects.Arc | null;
      const name = this.styleTabContainer.getByName(`style-theme-name-${option.id}`) as Phaser.GameObjects.Text | null;
      const status = this.styleTabContainer.getByName(
        `style-theme-status-${option.id}`,
      ) as Phaser.GameObjects.Text | null;
      circle?.setAlpha(unlocked ? 1 : 0.3);
      circle?.setStrokeStyle(selected ? 3 : 2, selected ? 0xffffff : 0xfdf6ec, selected ? 1 : 0.4);
      name?.setAlpha(unlocked ? 1 : 0.4);
      const statusText = selected ? 'Selected' : unlocked ? 'Tap to select' : `🔒 🐟 ${option.unlockFish}`;
      status?.setText(statusText);
    }
  }

  /**
   * Celebrates discovering a cat for the first time ever (Lion gets its own bigger moment).
   * Fixed at a prominent spot near the top of the arena — not anchored to the merge point, which
   * can be buried mid-pile and easy to miss — with a solid backing pill and a real hold so it's
   * actually readable, not just glimpsed.
   */
  private showDiscoveryBanner(level: number) {
    const data = getCatData(level);
    this.showCelebrationBanner({
      portraitTextureKey: textureKeyForLevel(level, this.cosmetics.getSelectedThemeId()),
      eyebrow: 'NEW CAT DISCOVERED!',
      title: data.name,
      accentColor: 0xffd873,
    });
  }

  /** Same beat as a cat discovery, but for a milestone achievement — a distinct accent color, an emoji instead of a portrait. */
  private showAchievementBanner(id: string) {
    const achievement = ACHIEVEMENTS.find((a) => a.id === id);
    if (!achievement) {
      return;
    }
    this.showCelebrationBanner({
      portraitEmoji: achievement.icon,
      eyebrow: 'ACHIEVEMENT UNLOCKED!',
      title: achievement.name,
      accentColor: ACHIEVEMENT_ACCENT,
    });
  }

  /** Unlocks an achievement (idempotent) and celebrates it, unless `silent` — used when a bigger moment already owns the spotlight. */
  private tryUnlockAchievement(id: string, opts: { silent?: boolean } = {}) {
    if (this.achievements.unlock(id) && !opts.silent) {
      this.showAchievementBanner(id);
      this.vibrate([20, 40, 20, 40, 60]);
    }
  }

  /** Every quests.recordX() call funnels through here — grants the Fish and celebrates the
   * instant a quest's progress first crosses its target (QuestSystem itself only owns the
   * progress data, never touches currency/UI). A no-op call site (recordX() returning null,
   * the overwhelmingly common case — most merges don't complete anything) costs nothing more
   * than the one null check. */
  private handleQuestProgress(completed: ActiveQuest | null) {
    this.refreshMissionTracker();
    if (!completed) {
      return;
    }
    this.currency.add(completed.rewardFish);
    this.showToast(`${completed.icon} Quest complete: ${completed.name}! +${completed.rewardFish} 🐟`);
    this.vibrate([20, 40, 20, 40, 60]);
  }

  /** No-op on desktop/unsupported browsers (Vibration API is mobile-only) and silently swallows
   * any exception — some browsers throw rather than returning false when called outside a user
   * gesture. Gated on its own Haptics setting, independent of Music/SFX — some players want the
   * buzz but not the sound, or vice versa. */
  private vibrate(pattern: number | number[]) {
    if (!this.settings.hapticsEnabled) {
      return;
    }
    try {
      navigator.vibrate?.(pattern);
    } catch {
      // Some browsers throw instead of returning false for disallowed/unsupported calls.
    }
  }

  /**
   * Shared "pop in, hold, rise and fade" banner mechanics used by both cat discoveries and
   * achievement unlocks — a fixed spot near the top of the arena, readable over any background.
   */
  private showCelebrationBanner(opts: {
    portraitTextureKey?: string;
    portraitEmoji?: string;
    eyebrow: string;
    title: string;
    accentColor: number;
    holdMs?: number;
    /** Shifts the banner down from its default spot, for when two can be on screen together. */
    yOffset?: number;
    /** Final size multiplier (default 1) — for a moment that should read bigger than a discovery. */
    scale?: number;
  }) {
    const { portraitTextureKey, portraitEmoji, eyebrow, title, accentColor, holdMs = 1300, yOffset = 0, scale: finalScale = 1 } = opts;
    const accentHex = `#${accentColor.toString(16).padStart(6, '0')}`;
    const width = 260;
    const textX = -width / 2 + 62;
    const textMaxWidth = width - 62 - 16; // right margin so a long title wraps instead of running past the box edge

    const eyebrowText = this.add
      .text(textX, 0, eyebrow, {
        fontFamily: UI_FONT_FAMILY,
        fontSize: '11px',
        color: accentHex,
        fontStyle: 'bold',
      })
      .setOrigin(0, 0.5);

    // A short cat/achievement name fits on one line at the box's original size; a longer phrase
    // (e.g. the zone-transition banner's "THE OUTSIDE WORLD AWAITS") wraps to two lines instead
    // of overflowing past the box — measured and centered below rather than a fixed y, so the box
    // grows to fit instead of clipping.
    const titleText = this.add
      .text(textX, 0, title, {
        fontFamily: FONT_FAMILY,
        fontSize: '19px',
        color: '#fdf6ec',
        fontStyle: 'bold',
        wordWrap: { width: textMaxWidth },
        lineSpacing: 2,
      })
      .setOrigin(0, 0.5);

    const gap = 6;
    const stackHeight = eyebrowText.height + gap + titleText.height;
    const height = Math.max(58, stackHeight + 24);
    const stackTop = -stackHeight / 2;
    eyebrowText.setY(stackTop + eyebrowText.height / 2);
    titleText.setY(stackTop + eyebrowText.height + gap + titleText.height / 2);

    const bg = this.add.rectangle(0, 0, width, height, 0x1a1410, 0.9).setStrokeStyle(2, accentColor, 1);
    const children: Phaser.GameObjects.GameObject[] = [bg];

    if (portraitTextureKey) {
      const portrait = this.add.image(-width / 2 + 34, 0, portraitTextureKey);
      portrait.setScale(44 / portrait.height);
      children.push(portrait);
    } else if (portraitEmoji) {
      children.push(this.add.text(-width / 2 + 34, 0, portraitEmoji, { fontSize: '30px' }).setOrigin(0.5));
    }

    children.push(eyebrowText, titleText);

    const banner = this.add.container(GAME_WIDTH / 2, CONTAINER_TOP + 74 + yOffset, children);
    banner.setDepth(600);
    banner.setScale(0.5);
    banner.setAlpha(0);

    this.tweens.add({
      targets: banner,
      scale: finalScale,
      alpha: 1,
      duration: 220,
      ease: 'Back.easeOut',
      onComplete: () => {
        this.time.delayedCall(holdMs, () => {
          this.tweens.add({
            targets: banner,
            y: banner.y - 30,
            alpha: 0,
            duration: 500,
            ease: 'Cubic.easeOut',
            onComplete: () => banner.destroy(),
          });
        });
      },
    });
  }

  /** The first-ever Lion: golden flash, camera punch, a roar, and a bonus — "THE KING HAS ARRIVED". */
  private showLionCinematic() {
    this.audio.playLionRoar();
    this.playMilestoneCinematic({
      tintColor: 0xffd873,
      textColor: '#ffd873',
      title: '👑 THE KING HAS ARRIVED 👑',
      bonus: LION_DISCOVERY_BONUS,
    });
  }

  /** The first-ever Celestial Cat: the same big beat, recolored cosmic-purple, with a bigger bonus. */
  private showCelestialCinematic() {
    this.audio.playCelestialChime();
    this.playMilestoneCinematic({
      tintColor: 0x8a6dff,
      textColor: '#c9b6ff',
      title: '✨ THE CELESTIAL CAT AWAKENS ✨',
      bonus: CELESTIAL_DISCOVERY_BONUS,
    });
  }

  /**
   * First-ever discovery of a Big Cat that isn't Lion or Celestial (Cheetah, Leopard, Tiger,
   * White Lion, Golden Lion) — the same cinematic beat, but skips the camera zoom-punch so Lion
   * and Celestial Cat still read as the two biggest moments in the run rather than being matched.
   */
  private showNewSpeciesCinematic(level: number) {
    const data = getCatData(level);
    this.audio.playMergeTone(level);
    this.playMilestoneCinematic({
      tintColor: 0xffd873,
      textColor: '#ffd873',
      title: `🌟 NEW SPECIES! 🌟\n${data.name}`,
      subtitle: 'Added to your Cat-alogue!',
      bonus: NEW_SPECIES_BONUS,
      zoomPunch: false,
    });
  }

  /**
   * Shared "big moment" cinematic beat: freezes attention on a colored flash, a camera punch,
   * and a title card, plus a score bonus. Lion, Celestial Cat, and every other Big Cat's first
   * discovery all use this, just recolored/retitled and (for the non-Lion/Celestial ones)
   * lighter — see each caller for the sound it plays.
   */
  private playMilestoneCinematic(opts: {
    tintColor: number;
    textColor: string;
    title: string;
    subtitle?: string;
    bonus: number;
    zoomPunch?: boolean;
  }) {
    const { tintColor, textColor, title: titleStr, subtitle, bonus, zoomPunch = true } = opts;
    const finalBonus = Math.round(bonus * this.quests.scoreMultiplier);
    this.score.add(finalBonus);
    this.refreshScoreText();

    const darken = this.add.rectangle(0, 0, GAME_WIDTH, GAME_HEIGHT, 0x000000, 0).setOrigin(0, 0).setDepth(900);
    const glow = this.add
      .image(GAME_WIDTH / 2, GAME_HEIGHT / 2, GOLDEN_GLOW_TEXTURE)
      .setDepth(901)
      .setBlendMode(Phaser.BlendModes.ADD)
      .setTint(tintColor)
      .setAlpha(0);
    glow.setDisplaySize(GAME_WIDTH * 2.5, GAME_WIDTH * 2.5);

    const title = this.add
      .text(GAME_WIDTH / 2, subtitle ? GAME_HEIGHT / 2 - 16 : GAME_HEIGHT / 2, titleStr, {
        fontFamily: FONT_FAMILY,
        fontSize: '22px',
        color: textColor,
        fontStyle: 'bold',
        align: 'center',
        stroke: '#3a2b22',
        strokeThickness: 5,
        wordWrap: { width: GAME_WIDTH - 60 },
      })
      .setOrigin(0.5)
      .setDepth(902)
      .setAlpha(0)
      .setScale(0.5);

    const subtitleText = subtitle
      ? this.add
          .text(GAME_WIDTH / 2, title.y + 58, subtitle, {
            fontFamily: UI_FONT_FAMILY,
            fontSize: '14px',
            color: '#fdf6ec',
            fontStyle: 'bold',
            stroke: '#3a2b22',
            strokeThickness: 3,
          })
          .setOrigin(0.5)
          .setDepth(902)
          .setAlpha(0)
      : null;

    this.shakeCamera(400, 0.01);
    this.tweens.add({ targets: darken, alpha: 0.4, duration: 220, yoyo: true, hold: 250 });
    this.tweens.add({ targets: glow, alpha: 0.85, duration: 320, yoyo: true, hold: 200 });

    if (zoomPunch && !this.prefersReducedMotion) {
      const zoomInDuration = 450;
      this.time.delayedCall(180, () => {
        this.cameras.main.zoomTo(1.12, zoomInDuration, 'Sine.easeOut');
      });
      // Scheduled by fixed delay rather than a zoomTo completion callback — that callback fires
      // repeatedly with a `progress` value that can skip past exactly 1 between ticks, which left
      // the camera permanently zoomed in when the follow-up zoom-back never triggered.
      //
      // `force: true` matters here too: this fires at the exact millisecond the first zoom is due
      // to finish, and Phaser's zoomTo silently no-ops if it thinks a zoom is still `isRunning` —
      // which it can still believe for one frame at that exact boundary depending on update order.
      // Without force, that race intermittently left the camera stuck zoomed in forever.
      this.time.delayedCall(180 + zoomInDuration, () => {
        this.cameras.main.zoomTo(1, 550, 'Sine.easeInOut', true);
      });
    }

    this.time.delayedCall(260, () => {
      title.setAlpha(1);
      this.tweens.add({ targets: title, scale: 1, duration: 280, ease: 'Back.easeOut' });
      if (subtitleText) {
        this.time.delayedCall(200, () => {
          this.tweens.add({ targets: subtitleText, alpha: 1, duration: 250 });
        });
      }
      this.time.delayedCall(1700, () => {
        this.tweens.add({
          targets: title,
          alpha: 0,
          y: title.y - 30,
          duration: 500,
          onComplete: () => title.destroy(),
        });
        if (subtitleText) {
          this.tweens.add({ targets: subtitleText, alpha: 0, y: subtitleText.y - 30, duration: 500, onComplete: () => subtitleText.destroy() });
        }
      });
    });

    this.time.delayedCall(2300, () => {
      darken.destroy();
      glow.destroy();
    });
  }

  /** Yarn Ball: nudges every cat on the board horizontally toward the arena's center column. */
  private activateYarnBall() {
    this.purrMeter.consume();
    this.refreshPurrBar();
    this.audio.playPowerUp();
    this.handleQuestProgress(this.quests.recordYarnBall());

    // The meter filling and the tap that spends it were already clear, but the payout itself
    // (cats getting nudged toward center) is easy to miss mid-drop and gives no sense that
    // something was *earned* — a QA pass flagged this as feeling muted next to every other merge
    // event's toast/sparks/banner. A quick burst at the bar plus a named toast closes that gap.
    const burstX = this.purrBarLeft + this.purrBarWidth / 2;
    const burstY = this.purrBarY + PURR_BAR_HEIGHT / 2;
    this.spawnComboSparks(burstX, burstY, 6);
    this.showToast('🧶 Yarn Ball!');

    const centerX = (CONTAINER_LEFT + CONTAINER_RIGHT) / 2;
    for (const body of this.matter.world.getAllBodies()) {
      const cat = body.gameObject;
      if (!(cat instanceof Cat)) {
        continue;
      }
      const pull = (centerX - cat.x) * 0.06;
      const velocity = (body as unknown as { velocity: { x: number; y: number } }).velocity;
      this.matter.body.setVelocity(body, { x: velocity.x + pull, y: velocity.y });
    }
  }

  /** A quick expanding-ring flash at the merge point — gold for a Golden Cat merge, warm orange otherwise. */
  private showMergeBurst(x: number, y: number, isGolden: boolean) {
    const ring = this.add.circle(x, y, 6, isGolden ? 0xffd873 : 0xffab73, 0.55).setDepth(400);
    ring.setStrokeStyle(2, isGolden ? 0xffd873 : 0xff8f4d, 0.9);

    this.tweens.add({
      targets: ring,
      radius: isGolden ? 70 : 46,
      alpha: 0,
      duration: isGolden ? 480 : 320,
      ease: 'Cubic.easeOut',
      onComplete: () => ring.destroy(),
    });
  }

  /** A handful of small sparks radiating out from a combo popup — more of them, and further, the bigger the chain. */
  private spawnComboSparks(x: number, y: number, combo: number) {
    const count = Math.min(4 + combo, 10);
    const distance = Math.min(28 + combo * 4, 60);
    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2 + Math.random() * 0.4;
      const spark = this.add.circle(x, y, 3, 0xffd873, 0.9).setDepth(499);
      this.tweens.add({
        targets: spark,
        x: x + Math.cos(angle) * distance,
        y: y + Math.sin(angle) * distance,
        alpha: 0,
        scale: 0.3,
        duration: 380,
        ease: 'Cubic.easeOut',
        onComplete: () => spark.destroy(),
      });
    }
  }

  /**
   * The bigger the chain, the more it should announce itself: a thicker outline + drop shadow so
   * it doesn't get lost against a busy board, a small screen shake once the chain is real (3+),
   * a handful of sparks radiating from the merge point, and — only for the top "KINGDOM COMBO!"
   * tier — a crown that pops in above the text.
   */
  private showComboPopup(combo: number, x: number, y: number) {
    const text = this.add
      .text(x, y - 10, comboLabel(combo), {
        fontFamily: FONT_FAMILY,
        fontSize: '23px',
        color: '#ff6f3c',
        fontStyle: 'bold',
        stroke: '#3a2b22',
        strokeThickness: 5,
      })
      .setOrigin(0.5)
      .setDepth(500)
      .setScale(0.4)
      .setShadow(2, 3, '#000000', 4, true, true);

    // Centered on the merge point, so a long word ("KINGDOM COMBO!") merging near a wall ran off
    // the board edge. Keep the whole word inside it, with a little margin.
    const halfWidth = text.width / 2 + 6;
    x = Phaser.Math.Clamp(x, CONTAINER_LEFT + halfWidth, CONTAINER_RIGHT - halfWidth);
    text.setX(x);

    if (combo >= 3) {
      this.shakeCamera(Math.min(90 + combo * 15, 220), Math.min(0.003 + combo * 0.0007, 0.009));
    }
    this.spawnComboSparks(x, y, combo);

    let crown: Phaser.GameObjects.Text | null = null;
    if (combo >= MAX_COMBO_TIER) {
      crown = this.add
        .text(x, y - 34, '👑', { fontSize: '20px' })
        .setOrigin(0.5)
        .setDepth(500)
        .setAlpha(0)
        .setScale(0.3);
    }

    // Punchy scale-in "pop", a real hold so it can actually be read, then rise-and-fade.
    this.tweens.add({
      targets: text,
      scale: 1,
      duration: 160,
      ease: 'Back.easeOut',
      onComplete: () => {
        if (crown) {
          this.tweens.add({ targets: crown, alpha: 1, scale: 1, duration: 200, ease: 'Back.easeOut' });
        }
        this.tweens.add({
          targets: [text, crown].filter((t): t is Phaser.GameObjects.Text => t !== null),
          y: '-=40',
          alpha: 0,
          duration: 600,
          delay: 550,
          ease: 'Cubic.easeOut',
          onComplete: () => {
            text.destroy();
            crown?.destroy();
          },
        });
      },
    });
  }

  private drawDangerLine(color: number, alpha: number) {
    this.dangerLineGraphics.clear();
    this.dangerLineGraphics.lineStyle(2, color, alpha);
    this.dangerLineGraphics.lineBetween(CONTAINER_LEFT, this.dangerLineY, CONTAINER_RIGHT, this.dangerLineY);
  }

  /** Escalates the danger line's color toward alarm-red and shakes the screen once past the halfway point. */
  private updateDangerVisuals(progress: number) {
    const color = Phaser.Display.Color.Interpolate.ColorWithColor(
      Phaser.Display.Color.ValueToColor(DANGER_COLOR_START),
      Phaser.Display.Color.ValueToColor(DANGER_COLOR_END),
      100,
      Math.round(progress * 100),
    );
    this.drawDangerLine(Phaser.Display.Color.GetColor(color.r, color.g, color.b), 0.8 + progress * 0.2);

    if (progress > 0.5 && !this.hasShakenThisDanger) {
      this.hasShakenThisDanger = true;
      this.shakeCamera(150, 0.006);
    }
  }

  private resetDangerVisuals() {
    this.drawDangerLine(DANGER_COLOR_START, 0.8);
    this.hasPlayedDangerWarning = false;
    this.hasShakenThisDanger = false;
  }

  /** Rewards surviving a real scare — the board clearing the danger line after a meaningful close call. */
  private showClutchSave() {
    const clutchBonus = Math.round(CLUTCH_SAVE_BONUS * this.quests.scoreMultiplier);
    this.score.add(clutchBonus);
    this.refreshScoreText();
    this.audio.playClutchSave();
    // Delayed rather than fired immediately: the achievement banner renders at nearly the same
    // spot as the "CLUTCH SAVE!" popup below, and both showing at once (only possible the very
    // first time this fires) rendered as garbled overlapping text. Staggering them lets the
    // popup rise and fade out of the way first.
    this.time.delayedCall(1000, () => this.tryUnlockAchievement('clutch_save'));

    const text = this.add
      .text(GAME_WIDTH / 2, CONTAINER_TOP + 60, `CLUTCH SAVE! +${CLUTCH_SAVE_BONUS}`, {
        fontFamily: FONT_FAMILY,
        fontSize: '25px',
        color: '#2ecc71',
        fontStyle: 'bold',
      })
      .setOrigin(0.5)
      .setDepth(500)
      .setScale(0.4);

    this.tweens.add({
      targets: text,
      scale: 1,
      duration: 180,
      ease: 'Back.easeOut',
      onComplete: () => {
        this.tweens.add({
          targets: text,
          y: text.y - 40,
          alpha: 0,
          duration: 700,
          delay: 650,
          ease: 'Cubic.easeOut',
          onComplete: () => text.destroy(),
        });
      },
    });
  }

  /** The "spend Fish to keep going" prompt — deliberately much lighter-weight than the full Game
   * Over overlay (no portrait, no glow) since it's meant to read as a quick fork in the road, not
   * a destination screen in its own right. */
  private buildReviveOfferOverlay(): Phaser.GameObjects.Container {
    const centerX = GAME_WIDTH / 2;
    const centerY = GAME_HEIGHT / 2;
    const overlayBg = this.add.rectangle(0, 0, GAME_WIDTH, GAME_HEIGHT, 0x000000, 0.72).setOrigin(0, 0);
    // Taller than the original 300 — there are now up to two ways to continue (spend Fish, or
    // watch a rewarded ad) stacked instead of one, plus End run below both.
    const panel = createPanel(this, centerX, centerY, 300, 360, { radius: 28 });

    const title = this.add
      .text(centerX, centerY - 140, '😿 Oh no!', {
        fontFamily: FONT_FAMILY,
        fontSize: '28px',
        fontStyle: '800',
        color: '#3a2b22',
      })
      .setOrigin(0.5);

    this.reviveCostText = this.add
      .text(centerX, centerY - 88, '', {
        fontFamily: UI_FONT_FAMILY,
        fontSize: '17px',
        color: '#6f6152',
        align: 'center',
        lineSpacing: 6,
        wordWrap: { width: 260 },
      })
      .setOrigin(0.5);

    const reviveWithFish = createButton(this, centerX, centerY - 15, '▶  Continue', THEME.primary, {
      minWidth: 220,
      onTap: () => this.acceptRevive(),
    });
    this.reviveWithFishButton = reviveWithFish.container;

    // Only ever offered on the native Android build with a preloaded ad — see
    // MonetizationSystem's class doc for why the web build never shows this at all. Toggled
    // per-offer in showReviveOffer() rather than baked in here, since ad readiness can change
    // between one Game Over and the next.
    const reviveWithAd = createButton(this, centerX, centerY + 55, '📺  Watch ad — Free', THEME.info, {
      minWidth: 220,
      fontSize: 16,
      icon: 'play',
      onTap: () => this.acceptReviveViaAd(),
    });
    this.reviveWithAdButton = reviveWithAd.container;

    this.reviveOfferCenterY = centerY;
    const declineButton = this.add
      .text(centerX, centerY + 125, 'End run', {
        fontFamily: FONT_FAMILY,
        fontSize: '18px',
        fontStyle: '700',
        color: '#6f6152',
        // A padded chip so it reads as something tappable and has a fingertip-sized hit area (it
        // was a bare 15px word).
        backgroundColor: '#efe2cc',
        padding: { x: 26, y: 9 },
      })
      .setOrigin(0.5)
      .setInteractive({ useHandCursor: true });
    declineButton.on(
      'pointerdown',
      (_pointer: Phaser.Input.Pointer, _x: number, _y: number, event: Phaser.Types.Input.EventData) => {
        event.stopPropagation();
        this.declineRevive();
      },
    );
    this.reviveDeclineButton = declineButton;

    const container = this.add.container(0, 0, [
      overlayBg,
      panel,
      title,
      this.reviveCostText,
      reviveWithFish.container,
      reviveWithAd.container,
      declineButton,
    ]);
    container.setDepth(1000);
    container.setVisible(false);
    return container;
  }

  private buildGameOverOverlay(): Phaser.GameObjects.Container {
    const centerX = GAME_WIDTH / 2;
    const centerY = GAME_HEIGHT / 2;
    const overlayBg = this.add.rectangle(0, 0, GAME_WIDTH, GAME_HEIGHT, 0x000000, 0.65).setOrigin(0, 0);
    // Solid, not 0.65 alpha: the board showing through made the white text low-contrast, and the
    // shared panel's top sheen read as a lighter strip across the title on a dark fill — both off.
    // Tall enough for the Double Fish row (Android only) AND a five-line result AND a button row.
    const panel = createPanel(this, centerX, centerY, 360, 760, { radius: 30, fill: 0x241a12, fillAlpha: 1, sheen: false });

    const title = this.add
      .text(centerX, centerY - 300, 'CAT-ASTROPHE!', {
        fontFamily: FONT_FAMILY,
        fontSize: '30px',
        color: '#ffffff',
        fontStyle: 'bold',
      })
      .setOrigin(0.5);

    // Hidden by default — finalizeGameOver() shows it only when this run matched or beat the
    // persisted best (or, in Challenge mode, beat the friend's target score), and it's the thing
    // playBirthBounce-style entrance tweens below fire for. Text itself is swapped at show-time
    // between the two wordings — see finalizeGameOver.
    this.newBestBanner = this.add
      .text(centerX, centerY - 252, '🎉 NEW BEST! 🎉', {
        fontFamily: FONT_FAMILY,
        fontSize: '19px',
        fontStyle: '800',
        color: '#ffd873',
        stroke: '#3a2b22',
        strokeThickness: 4,
      })
      .setOrigin(0.5)
      .setVisible(false);

    // A soft glow behind the portrait so it reads as a celebratory "trophy" moment rather than a
    // small illustration pasted on a dark overlay — same golden-glow texture Golden Cats already
    // use elsewhere, just much bigger and dimmer here.
    this.finalCatGlow = this.add.image(centerX, centerY - 105, GOLDEN_GLOW_TEXTURE);
    this.finalCatGlow.setBlendMode(Phaser.BlendModes.ADD);
    this.finalCatGlow.setTint(0xffd873);
    this.finalCatGlow.setAlpha(0.5);
    this.finalCatGlow.setDisplaySize(260, 260);

    // Much larger and far more detailed than the small in-game sprite (see
    // portraitTextureKeyForLevel's own doc comment) — this is the one moment in the whole app
    // where a cat's art is the actual point of the screen, not just a board piece.
    this.finalCatPortrait = this.add.image(centerX, centerY - 105, portraitTextureKeyForLevel(1));

    this.finalScoreText = this.add
      .text(centerX, centerY + 100, '', {
        fontFamily: FONT_FAMILY,
        fontSize: '20px',
        color: '#ffffff',
        align: 'center',
      })
      .setOrigin(0.5);

    // Hidden by default, shown by finalizeGameOver() only when this run actually earned Fish and
    // a rewarded ad is available — see acceptDoubleFishViaAd. Same THEME.info + 'play' icon as
    // the revive offer's ad button, so "tap for a rewarded ad" reads as one visual language.
    this.doubleFishButton = createButton(this, centerX, centerY + 190, '', THEME.info, {
      fontSize: 16,
      minWidth: 220,
      icon: 'play',
      onTap: () => this.acceptDoubleFishViaAd(),
    });
    this.doubleFishButton.container.setVisible(false);

    // Real buttons instead of "tap anywhere to try again": players expect to see what a tap will
    // do (and want a way back to the Menu), and a stray late drop-tap could dismiss this screen
    // before the result had even been read.
    const playAgainButton = createButton(this, centerX - 84, centerY + 244, '▶  Play Again', THEME.primary, {
      fontSize: 17,
      minWidth: 156,
      onTap: () => void this.leaveGameOver('restart'),
    });
    const menuButton = createButton(this, centerX + 84, centerY + 244, '🏠  Menu', THEME.calm, {
      fontSize: 17,
      minWidth: 156,
      onTap: () => void this.leaveGameOver('menu'),
    });

    const shareButton = createButton(this, centerX, centerY + 298, 'Challenge a Friend', THEME.primary, {
      fontSize: 17,
      minWidth: 200,
      icon: 'trophy',
      onTap: () => this.shareScore(),
    });

    // Explicit platform buttons alongside the OS share sheet above — that sheet doesn't exist at
    // all on desktop browsers, and even on mobile some players would rather tap directly than
    // hunt through a sheet for the one app they actually want. Kept as emoji (an actual brand
    // logo would be more work to hand-draw and less recognizable than the platform's own glyph)
    // but given the same glass-circle treatment as every other icon in the app instead of a flat
    // rectangle chip.
    const socialRow = this.add.container(centerX, centerY + 348);
    const socialButtons: { emoji: string; onTap: () => void }[] = [
      { emoji: '💬', onTap: () => openWhatsAppShare(this.shareContent()) },
      { emoji: '🐦', onTap: () => openTwitterShare(this.shareContent()) },
      { emoji: '📘', onTap: () => openFacebookShare(this.shareContent()) },
    ];
    const socialRadius = 24;
    socialButtons.forEach((btn, i) => {
      const x = (i - (socialButtons.length - 1) / 2) * 58;
      const shadow = this.add.graphics();
      shadow.fillStyle(0x1a0f06, 0.3);
      shadow.fillCircle(x, 3, socialRadius);
      const bg = this.add.graphics();
      bg.fillStyle(0xfff6e8, 0.14);
      bg.fillCircle(x, 0, socialRadius);
      bg.lineStyle(1.5, 0xfff6e8, 0.4);
      bg.strokeCircle(x, 0, socialRadius - 0.75);
      const icon = this.add.text(x, 0, btn.emoji, { fontSize: '22px' }).setOrigin(0.5);
      const hit = this.add
        .rectangle(x, 0, socialRadius * 2, socialRadius * 2, 0x000000, 0)
        .setInteractive({ useHandCursor: true });
      hit.on(
        'pointerdown',
        (_pointer: Phaser.Input.Pointer, _x: number, _y: number, event: Phaser.Types.Input.EventData) => {
          event.stopPropagation();
          btn.onTap();
        },
      );
      socialRow.add([shadow, bg, icon, hit]);
    });

    const container = this.add.container(0, 0, [
      overlayBg,
      panel,
      title,
      this.newBestBanner,
      this.finalCatGlow,
      this.finalCatPortrait,
      this.finalScoreText,
      this.doubleFishButton.container,
      playAgainButton.container,
      menuButton.container,
      shareButton.container,
      socialRow,
    ]);
    container.setDepth(1000);
    container.setVisible(false);
    return container;
  }

  /** Same text+link every share path (Web Share, WhatsApp, X, Facebook) reads from — one place so
   * the wording can't drift between them. */
  private shareContent(): ShareContent {
    const bestCat = getCatData(this.highestLevelThisRun);
    
    // Passing on this run's own seed (not a fresh one) is the whole point of a challenge link —
    // the friend's spawn queue comes out in the exact same order ours did, a fair like-for-like
    // comparison. It's not a literal replay, though: MATTER_CONFIG has no fixed physics timestep,
    // so the *same* sequence of drops can still settle differently on their device's own frame
    // timing — hence "same cats" below, not "exact board" (that was the original, overstated
    // wording; softened once that gap was pointed out).
    const seed = this.challengeSeed ?? Date.now().toString();
    const url = new URL(window.location.href);
    url.searchParams.set('mode', 'challenge');
    url.searchParams.set('seed', seed);
    url.searchParams.set('target', this.score.score.toString());

    return {
      title: 'Cat-astrophe Challenge',
      text: `I reached ${bestCat.name} with a score of ${this.score.score} in Cat-astrophe! 🐱 Same cats, can you beat my score?`,
      url: url.toString(),
    };
  }

  /**
   * Shares the run via the Web Share API (native Android/iOS share sheet) with a screenshot of
   * the final board attached where the platform supports sharing files, falling back to a
   * text+link share, and finally to a clipboard copy on platforms with no Web Share API at all
   * (desktop browsers). A cancelled share sheet (AbortError) is not an error — the player just
   * closed it.
   */
  private shareScore() {
    const content = this.shareContent();

    const send = async (files?: File[]) => {
      const result = await shareViaWebShare(content, files);
      if (result === 'copied') {
        this.showToast('Copied to clipboard!');
      } else if (result === 'failed') {
        this.showToast('Could not share right now.');
      }
    };

    try {
      this.game.renderer.snapshot(async (snapshot) => {
        if (!(snapshot instanceof HTMLImageElement)) {
          void send();
          return;
        }
        try {
          const blob = await (await fetch(snapshot.src)).blob();
          void send([new File([blob], 'cat-astrophe-score.png', { type: 'image/png' })]);
        } catch {
          void send();
        }
      });
    } catch {
      void send();
    }
  }

  /** Small transient message over the game-over overlay — used by the share-fallback paths, and
   * (since Daily Quests) by reward toasts that can now genuinely land back-to-back — e.g. a single
   * merge crossing two different quests' targets at once, or Double Fish's own "+N more!" landing
   * right alongside an ad-quest completing off the very same ad watch. Queued rather than shown
   * immediately: two toasts firing in the same instant used to just render on top of each other at
   * the same fixed position, unreadable. */
  private toastQueue: string[] = [];
  private toastActive = false;

  private showToast(message: string) {
    this.toastQueue.push(message);
    if (!this.toastActive) {
      this.advanceToastQueue();
    }
  }

  private advanceToastQueue() {
    const message = this.toastQueue.shift();
    if (message === undefined) {
      this.toastActive = false;
      return;
    }
    this.toastActive = true;

    const toast = this.add
      .text(GAME_WIDTH / 2, GAME_HEIGHT / 2 + 335, message, {
        fontFamily: UI_FONT_FAMILY,
        fontSize: '14px',
        color: '#f7ecd9',
      })
      .setOrigin(0.5)
      .setDepth(1001)
      .setAlpha(0);

    this.tweens.add({
      targets: toast,
      alpha: 1,
      duration: 200,
      onComplete: () => {
        this.tweens.add({
          targets: toast,
          alpha: 0,
          duration: 400,
          delay: 1400,
          onComplete: () => {
            toast.destroy();
            this.advanceToastQueue();
          },
        });
      },
    });
  }

  private triggerGameOver() {
    this.isGameOver = true;
    this.tweens.killTweensOf(this.dangerWarningText); // stop the heartbeat pulse if it was mid-danger

    // Zen Mode never reaches here (no fail state), and only one revive per run — decline it once
    // and the run really is over, no second chance to reconsider once you're back at this point.
    // Affordability used to be the sole gate on even *showing* this offer, which meant a player
    // with 0 Fish never saw it at all — now a ready rewarded ad (Android only, see
    // MonetizationSystem) is a second, independent way in, so the offer still shows if either
    // path is available; showReviveOffer() itself decides which button(s) to actually display.
    const canOfferFish = this.currency.balance >= REVIVE_COST_FISH;
    if (this.mode !== 'zen' && !this.hasUsedRevive && (canOfferFish || monetization.canShowRewardedAd)) {
      this.showReviveOffer();
      return;
    }
    this.finalizeGameOver();
  }

  /** A brief "keep going" prompt shown before the real Game Over screen, the one time per run
   * it's offered. Declining (or the board somehow tapping through) falls straight into the normal
   * finalizeGameOver flow — this container never blocks that. */
  private showReviveOffer() {
    const canOfferFish = this.currency.balance >= REVIVE_COST_FISH;
    const canOfferAd = monetization.canShowRewardedAd;

    this.reviveCostText.setText(
      // Two deliberate short lines rather than one long sentence that wrapped mid-phrase.
      canOfferFish
        ? `Continue for 🐟 ${REVIVE_COST_FISH}?\nYou have 🐟 ${this.currency.balance}`
        : `Not enough 🐟 (need ${REVIVE_COST_FISH})\nWatch an ad to continue instead?`,
    );
    this.reviveWithFishButton.setVisible(canOfferFish);
    setContainerInteractive(this.reviveWithFishButton, canOfferFish);
    this.reviveWithAdButton.setVisible(canOfferAd);
    setContainerInteractive(this.reviveWithAdButton, canOfferAd);

    // Re-flow the stack so a single available option sits centered rather than leaving an empty
    // gap where the other one would have been — this is the common case on the web build, which
    // never offers the ad path at all (see MonetizationSystem's class doc).
    const centerY = this.reviveOfferCenterY;
    if (canOfferFish && canOfferAd) {
      this.reviveWithFishButton.setY(centerY - 15);
      this.reviveWithAdButton.setY(centerY + 55);
      this.reviveDeclineButton.setY(centerY + 125);
    } else {
      const soleButton = canOfferFish ? this.reviveWithFishButton : this.reviveWithAdButton;
      soleButton.setY(centerY + 20);
      this.reviveDeclineButton.setY(centerY + 90);
    }

    this.reviveOfferContainer.setVisible(true);
    setContainerInteractive(this.reviveOfferContainer, true);
    this.pushModalHistoryEntry();
  }

  /** Spends the Fish, then hands off to the shared revive logic below. */
  private acceptRevive() {
    if (!this.currency.spend(REVIVE_COST_FISH)) {
      return; // balance changed out from under us somehow — just fall through to Game Over below
    }
    this.performRevive();
  }

  /** Rewarded-ad path: only spends the *ad*, not any Fish. Leaves the offer up (rather than
   * falling through to Game Over) if the ad failed to show, so the player can still fall back to
   * the Fish option or End run — a missed ad load shouldn't feel like it cost them their run. */
  private async acceptReviveViaAd() {
    const earned = await monetization.showRewardedAd();
    if (!earned) {
      this.reviveWithAdButton.setVisible(monetization.canShowRewardedAd);
      setContainerInteractive(this.reviveWithAdButton, monetization.canShowRewardedAd);
      this.showToast("Ad didn't finish — try again or spend 🐟");
      return;
    }
    // Counts toward the "watch N ads" quest regardless of which rewarded-ad path earned it —
    // there's no dedicated ad-only placement in this game, just whichever offer the player
    // reached for. A stacked toast (this quest completing right alongside the revive itself) is
    // fine now that showToast queues instead of overlapping.
    this.handleQuestProgress(this.quests.recordAdWatched());
    this.performRevive();
  }

  /** Game Over's "Double Fish" rewarded-ad path — mirrors acceptReviveViaAd's shape exactly. The
   * button stays up (rather than hiding) if the ad failed to show, so a dropped/skipped ad reads
   * as "try again", not "you missed your chance". */
  private async acceptDoubleFishViaAd() {
    const earned = await monetization.showRewardedAd();
    if (!earned) {
      this.showToast("Ad didn't finish — try again?");
      return;
    }
    this.handleQuestProgress(this.quests.recordAdWatched());
    this.currency.add(this.pendingDoubleFishAmount);
    this.showToast(`+${this.pendingDoubleFishAmount} 🐟 more!`);
    this.doubleFishButton.container.setVisible(false);
    setContainerInteractive(this.doubleFishButton.container, false);
  }

  /** Clears the cats crowding the danger line so there's actually room to keep playing, and
   * resumes the run in place — same board, same score, just breathing room back. Shared by both
   * the Fish and rewarded-ad revive paths once each has separately confirmed payment. */
  private performRevive() {
    this.hasUsedRevive = true;
    this.reviveOfferContainer.setVisible(false);
    setContainerInteractive(this.reviveOfferContainer, false);
    this.consumeModalHistoryEntry();
    this.isGameOver = false;

    // Clear a bit below the line too (not just strictly-above it) so the player gets real room to
    // work with, not just barely enough to immediately re-trigger danger on the very next rest.
    const clearThreshold = this.dangerLineY + 70;
    for (const body of this.matter.world.getAllBodies()) {
      const cat = body.gameObject;
      if (!(cat instanceof Cat) || cat.y - cat.radius >= clearThreshold) {
        continue;
      }
      this.tweens.add({
        targets: cat,
        alpha: 0,
        scale: 0,
        duration: 220,
        ease: 'Cubic.easeIn',
        onComplete: () => cat.destroy(),
      });
    }

    this.dangerLine.reset();
    this.resetDangerVisuals();
    this.hasPlayedDangerWarning = false;
    this.hasShakenThisDanger = false;
  }

  private declineRevive(fromBackButton = false) {
    this.reviveOfferContainer.setVisible(false);
    setContainerInteractive(this.reviveOfferContainer, false);
    if (!fromBackButton) {
      this.consumeModalHistoryEntry();
    }
    this.finalizeGameOver();
  }

  /** Set once a Game Over button is tapped so a double-tap can't run the exit (and its interstitial) twice. */
  private leavingGameOver = false;

  /** Game Over's exit: Play Again (restart) or Menu. Used to be a "tap anywhere" handler. */
  private async leaveGameOver(destination: 'restart' | 'menu') {
    if (this.leavingGameOver) {
      return;
    }
    this.leavingGameOver = true;
    // Banner comes down the moment the player acts on this screen — restart tears down and
    // rebuilds the scene, but a native overlay isn't part of that display list and won't clean
    // itself up on its own.
    void monetization.hideBanner();
    // The natural-break interstitial spot: the player has already seen their result and has just
    // chosen to leave it, rather than mid-drop or before they've even seen their score. No-ops
    // entirely on web / with ads removed — see MonetizationSystem.adsDisabled.
    await monetization.showInterstitial();
    if (destination === 'menu') {
      this.scene.start('Menu');
      return;
    }
    // restartData(), not a bare { mode } — see its own doc comment; a Challenge run's seed and
    // target have to survive this restart on purpose, or "retry" quietly becomes "play a
    // stranger's random run instead of the friend's challenge you were actually retrying."
    this.scene.restart(this.restartData());
  }

  private finalizeGameOver() {
    const bestCat = getCatData(this.highestLevelThisRun);
    const fishEarned = fishEarnedForScore(this.score.score);
    if (fishEarned > 0) {
      this.currency.add(fishEarned);
    }

    // Nothing to double when this run earned 0 Fish — matches the summary text below, which
    // already omits the "+N earned" line in that case.
    this.pendingDoubleFishAmount = fishEarned;
    const canDoubleFish = fishEarned > 0 && monetization.canShowRewardedAd;
    this.doubleFishButton.setLabel(`Double Fish (+${fishEarned})`);
    this.doubleFishButton.container.setVisible(canDoubleFish);
    setContainerInteractive(this.doubleFishButton.container, canDoubleFish);

    const summary =
      fishEarned > 0
        ? `You reached ${bestCat.name}!\nScore: ${this.score.score}\nBest: ${this.score.best}\n+${fishEarned} 🐟 earned`
        : `You reached ${bestCat.name}!\nScore: ${this.score.score}\nBest: ${this.score.best}`;

    // ScoreSystem.add() already rolled `best` up to match `score` mid-run if this run set a new
    // one — by now the two being equal (and non-zero) IS the "new best" signal, no separate flag
    // to track through the whole run.
    const isNewBest = this.score.score > 0 && this.score.score >= this.score.best;
    // challengeBeatenThisRun is set the instant score first crosses targetScore (see onMerge) —
    // score only ever goes up, so "crossed it at some point this run" and "final score >= target"
    // are the same fact, no need to recompute the comparison here too.
    const challengeWon = this.mode === 'challenge' && this.challengeBeatenThisRun;
    this.vibrate(
      isNewBest || challengeWon ? [40, 40, 40, 40, 120] : [60, 50, 100],
    ); // a brighter pattern for a new best (or a beaten challenge), distinct from the plain falling one

    // Zen Mode has no fail state, so triggerGameOver is never called for it in the first place —
    // every run that gets here is Normal, Daily, or Challenge, all fair game for the leaderboard
    // (Challenge reuses a borrowed spawn seed, but that seed is exactly as random as a freshly
    // rolled one would have been — nothing about it makes the run easier or harder, so there's no
    // real-fairness reason to exclude it, just an earlier mislabeling as plain "normal").
    const rank = this.leaderboard.submit({
      score: this.score.score,
      catName: bestCat.name,
      date: todayKey(),
      mode: this.mode === 'daily' || this.mode === 'challenge' ? this.mode : 'normal',
    });

    // At most one bonus line — the game-over overlay only has so much vertical room before
    // running into the restart hint/share button below it, and a leaderboard rank plus a daily
    // (or challenge) result together would be two. Whichever mode this run actually was is always
    // the more specific, relevant line when more than one would otherwise apply.
    let bonusLine = '';
    if (this.mode === 'daily') {
      const isNewDailyBest = this.dailyChallenge.recordResult(this.score.score);
      bonusLine = isNewDailyBest ? "New best for today's challenge!" : `Today's best: ${this.dailyChallenge.bestScoreToday}`;
    } else if (this.mode === 'challenge' && this.targetScore !== undefined) {
      // No separate "you lost" banner/sound below for the miss case — same reasoning as
      // Vaporize's consolation score elsewhere in this file: telling the player exactly how close
      // they got invites a retry, a flat "you lost" just invites closing the tab.
      bonusLine = challengeWon
        ? `🏆 Challenge beaten! (target ${this.targetScore})`
        : `Missed the target by ${this.targetScore - this.score.score} — give it another shot!`;
    } else if (rank) {
      bonusLine = `#${rank} on the leaderboard!`;
    }

    this.finalScoreText.setText(bonusLine ? `${summary}\n${bonusLine}` : summary);
    this.gameOverContainer.setVisible(true);
    setContainerInteractive(this.gameOverContainer, true);
    // Native banner, the other of the two ad placements (see openPause) — shown once the actual
    // post-game summary is up, not during the revive-offer decision that can precede it.
    void monetization.showBanner();
    // Named distinctly from the unrelated showCelebrationBanner() *method* above (the generic
    // eyebrow+title achievement-toast used for discoveries elsewhere in this file) — this is
    // purely about whether to reveal newBestBanner below, nothing to do with that other mechanism.
    // A Challenge run always gets the Challenge-specific wording when it won, even if this score
    // also happens to be a new personal best — you're here because of the friend's target, and
    // "NEW BEST" would be actively wrong/confusing if you beat the target without also beating
    // your own best (two independent numbers). Every other case keeps the existing wording.
    const revealBanner = isNewBest || challengeWon;
    this.newBestBanner
      .setText(this.mode === 'challenge' && challengeWon ? '🏆 CHALLENGE BEATEN! 🏆' : '🎉 NEW BEST! 🎉')
      .setVisible(revealBanner)
      .setScale(0.6)
      .setAlpha(0);

    // The big portrait (see portraitTextureKeyForLevel) pops in with a bounce rather than just
    // appearing — this is the one screen in the whole app where a cat's art is the actual point,
    // so it earns a proper entrance instead of a flat setVisible(true) like the rest of the overlay.
    const targetHeight = 190;
    this.finalCatPortrait.setTexture(
      portraitTextureKeyForLevel(this.highestLevelThisRun, this.cosmetics.getSelectedThemeId()),
    );
    const portraitScale = targetHeight / this.finalCatPortrait.height;
    this.finalCatPortrait.setScale(portraitScale * 0.4).setAlpha(0);
    this.finalCatGlow.setScale(0.4).setAlpha(0);
    this.tweens.add({
      targets: this.finalCatGlow,
      scale: 1,
      alpha: 0.5,
      duration: 420,
      delay: 120,
      ease: 'Sine.easeOut',
    });
    this.tweens.add({
      targets: this.finalCatPortrait,
      scaleX: portraitScale,
      scaleY: portraitScale,
      alpha: 1,
      duration: 480,
      delay: 120,
      ease: 'Back.easeOut',
      onComplete: () => {
        if (revealBanner) {
          this.tweens.add({
            targets: this.newBestBanner,
            scale: 1,
            alpha: 1,
            duration: 260,
            ease: 'Back.easeOut',
          });
          this.spawnCelebrationBurst(GAME_WIDTH / 2, GAME_HEIGHT / 2 - 105);
        }
      },
    });
  }

  /** A short shower of confetti from the top of the board — the "NEW BEST!" moment. Uses Phaser's
   * own Math.Between (never this.rng, which must only ever be consumed by cat rolls so seeded
   * Daily/Challenge runs stay identical). Skipped under reduced motion. */
  private spawnConfetti(count = 40) {
    if (this.prefersReducedMotion) {
      return;
    }
    const colors = [0xffd873, 0xff6f9c, 0x8fd3ff, 0xa5e887, 0xffffff];
    for (let i = 0; i < count; i++) {
      const startX = Phaser.Math.Between(CONTAINER_LEFT, CONTAINER_RIGHT);
      const piece = this.add
        .rectangle(startX, CONTAINER_TOP - 6, Phaser.Math.Between(6, 10), Phaser.Math.Between(10, 16), colors[i % colors.length])
        .setDepth(700)
        .setAngle(Phaser.Math.Between(0, 360));
      this.tweens.add({
        targets: piece,
        x: startX + Phaser.Math.Between(-50, 50),
        y: CONTAINER_TOP + Phaser.Math.Between(260, 560),
        angle: piece.angle + Phaser.Math.Between(240, 540),
        alpha: 0,
        duration: Phaser.Math.Between(1500, 2400),
        delay: Phaser.Math.Between(0, 450),
        ease: 'Sine.easeIn',
        onComplete: () => piece.destroy(),
      });
    }
  }

  /** A wider, longer-lived, more colorful burst than spawnComboSparks — reserved for the rarer
   * "beat your own best score" moment on the game-over screen, not every ordinary merge. */
  private spawnCelebrationBurst(x: number, y: number) {
    const colors = [0xffd873, 0xff6f9c, 0x8fd3ff, 0xffffff];
    const count = 16;
    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2 + Math.random() * 0.3;
      const distance = 90 + Math.random() * 60;
      const spark = this.add
        .circle(x, y, 4 + Math.random() * 3, colors[i % colors.length], 0.95)
        .setDepth(1001);
      this.tweens.add({
        targets: spark,
        x: x + Math.cos(angle) * distance,
        y: y + Math.sin(angle) * distance,
        alpha: 0,
        scale: 0.2,
        duration: 700 + Math.random() * 300,
        ease: 'Cubic.easeOut',
        onComplete: () => spark.destroy(),
      });
    }
  }

  /**
   * The "Vaporize" milestone reaction (see VAPORIZE_TRIGGERS) — a toast naming what happened,
   * briefly freezes physics, sweeps an expanding shockwave ring out from the triggering merge, and
   * clears every cat at `maxLevelCleared` or below once the ring reaches it. Quietly no-ops if the
   * board doesn't actually have any cat that low right now — a roar, a flash, and a toast for
   * clearing nothing would read as a bug, not an event.
   */
  private triggerVaporize(maxLevelCleared: number, originX: number, originY: number) {
    const targets: Cat[] = [];
    for (const body of this.matter.world.getAllBodies()) {
      const cat = body.gameObject;
      if (cat instanceof Cat && cat.level <= maxLevelCleared) {
        targets.push(cat);
      }
    }
    if (targets.length === 0) {
      return;
    }
    this.handleQuestProgress(this.quests.recordVaporize());

    this.audio.playLionRoar();
    this.shakeCamera(300, 0.012);
    this.vibrate([30, 40, 60]);
    // The sound/shake/shockwave alone don't say *why* a pile of cats just vanished — first time
    // it happens, that reads as "did I just lose my cats to a bug?" rather than a payoff. Every
    // time, not just the first (it only ever fires twice a run at most, and the count changes),
    // same call as the Yarn Ball toast elsewhere in this file.
    this.showToast(`🌪️ Cleared ${targets.length} small cat${targets.length === 1 ? '' : 's'} — more room to grow!`);
    // Physics pauses for the beat (Scene tweens — the ring, the puffs — aren't gated by this and
    // keep animating), then resumes once every target has been swept and destroyed.
    this.matter.world.pause();

    const maxDistance = Math.max(...targets.map((cat) => Phaser.Math.Distance.Between(originX, originY, cat.x, cat.y)));

    const ring = this.add.circle(originX, originY, 4, 0xfff066, 0).setDepth(950);
    ring.setStrokeStyle(5, 0xfff066, 0.9);
    this.tweens.add({
      targets: ring,
      radius: maxDistance * 1.15,
      alpha: 0,
      duration: VAPORIZE_FREEZE_MS,
      ease: 'Cubic.easeOut',
      onComplete: () => ring.destroy(),
    });

    for (const cat of targets) {
      const distance = Phaser.Math.Distance.Between(originX, originY, cat.x, cat.y);
      // Staggered by how far the ring has to travel to reach it, so the clear reads as a wave
      // sweeping across the board rather than every low-tier cat popping at once.
      const delay = maxDistance > 0 ? (distance / maxDistance) * VAPORIZE_FREEZE_MS * 0.8 : 0;
      // Consolation credit, not a full merge payout — this cat never got to actually merge up
      // itself, but deleting it for zero return would read as the game taking progress away
      // rather than clearing clutter. Deliberately not run through ComboSystem: this is a
      // cleanup, not a skillful chain the player pulled off.
      const consolation = getCatData(cat.level).points;
      this.time.delayedCall(delay, () => {
        if (!cat.active) {
          return; // could already be gone — destroyed by something else in the same frozen beat
        }
        const finalConsolation = Math.round(consolation * this.quests.scoreMultiplier);
        this.score.add(finalConsolation);
        this.refreshScoreText();
        this.spawnVaporizePuff(cat.x, cat.y);
        cat.destroy();
      });
    }

    this.time.delayedCall(VAPORIZE_FREEZE_MS, () => this.matter.world.resume());
  }

  /** A soft, fading puff — reads as "gone", not "leveled up" (contrast with showMergeBurst's crisp ring). */
  private spawnVaporizePuff(x: number, y: number) {
    const puff = this.add.circle(x, y, 10, 0xffffff, 0.8).setDepth(951);
    this.tweens.add({
      targets: puff,
      radius: 34,
      alpha: 0,
      duration: 260,
      ease: 'Cubic.easeOut',
      onComplete: () => puff.destroy(),
    });
  }
}

