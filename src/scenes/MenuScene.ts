import Phaser from 'phaser';
import { FONT_FAMILY, GAME_HEIGHT, GAME_WIDTH } from '../config/gameConfig';
import type { GameMode } from '../config/gameConfig';
import { backgroundFrameTextureKey } from '../config/worldZones';
import { todaysModifier } from '../config/dailyChallenges';
import { ScoreSystem } from '../systems/ScoreSystem';
import { LeaderboardSystem } from '../systems/LeaderboardSystem';
import type { LeaderboardEntry } from '../systems/LeaderboardSystem';
import { DailyChallengeSystem } from '../systems/DailyChallengeSystem';
import { SettingsSystem } from '../systems/SettingsSystem';
import { CollectionSystem } from '../systems/CollectionSystem';
import { CosmeticsSystem } from '../systems/CosmeticsSystem';
import { CurrencySystem } from '../systems/CurrencySystem';
import { StoreSystem } from '../systems/StoreSystem';
import { StreakSystem } from '../systems/StreakSystem';
import { QuestSystem } from '../systems/QuestSystem';
import { exportSaveData, importSaveData } from '../systems/saveBackup';
import { getCatData, portraitTextureKeyForLevel } from '../config/catData';
import { shareViaWebShare } from '../systems/socialShare';
import { ensureAmbientMusic, setMusicMuted } from '../systems/MusicSystem';
import { THEME, bodyTextStyle, createButton, createIconButton, createPanel, setContainerInteractive } from '../ui/uiKit';
import { monetization } from '../systems/MonetizationSystem';

/** The public site these pages are served from. Inside the Android app the WebView's own origin is
 * https://localhost (the bundled copy of the game), where a relative '/terms.html' would either do
 * nothing or load a localhost page in place of opening a browser — and Play requires the policy to
 * be reachable at a real public URL anyway. On web, plain relative links keep working. */
const PUBLIC_SITE = 'https://cat-astrophe-rouge.vercel.app';

function publicPageUrl(path: string): string {
  return monetization.isNative ? `${PUBLIC_SITE}${path}` : path;
}

export class MenuScene extends Phaser.Scene {
  private leaderboardContainer!: Phaser.GameObjects.Container;
  private storeContainer!: Phaser.GameObjects.Container;
  private missionsContainer!: Phaser.GameObjects.Container;
  private dailyCalendarContainer!: Phaser.GameObjects.Container;
  private settings = new SettingsSystem();
  private muteIcon!: { container: Phaser.GameObjects.Container; setIcon: (n: 'speakerOn' | 'speakerOff') => void };
  private removeAdsLink?: Phaser.GameObjects.Text;
  private restorePurchaseLink?: Phaser.GameObjects.Text;

  // Mirrors GameScene's own modal/back-button bookkeeping (see its pushModalHistoryEntry doc
  // comment) so the Android back gesture closes the Leaderboard overlay instead of leaving the
  // app — a history entry is pushed only for the outermost modal open, and consumed on close.
  private modalHistoryDepth = 0;

  constructor() {
    super('Menu');
  }

  create() {
    const score = new ScoreSystem();
    const daily = new DailyChallengeSystem();
    const currency = new CurrencySystem();
    const modifier = todaysModifier();

    // Checked in before anything reads the Fish balance below, so a fresh streak bonus shows up
    // immediately in the stat chip rather than a stale number until the next Menu visit. Safe to
    // call every time this scene loads (including a same-day return from a run) — it only
    // advances the streak once per calendar day.
    const streak = new StreakSystem();
    const streakResult = streak.checkIn();
    if (streakResult.isNewDay && streakResult.fishBonus > 0) {
      currency.add(streakResult.fishBonus);
    }

    this.modalHistoryDepth = 0;
    // Removed first — scene.start('Menu') reuses this Scene object rather than reconstructing
    // it, so without this a return trip to Menu would register a second listener on top of the
    // first and a single back-press would fire the handler twice.
    window.removeEventListener('popstate', this.handleBackButton);
    window.addEventListener('popstate', this.handleBackButton);

    this.add.image(0, 0, backgroundFrameTextureKey('home', 1)).setOrigin(0, 0);
    this.add.rectangle(0, 0, GAME_WIDTH, GAME_HEIGHT, 0x1a1008, 0.4).setOrigin(0, 0);
    // A soft vertical gradient wash behind the title/buttons column — grounds that whole stack
    // against the busy illustrated room behind it without hiding the art, the way a frosted panel
    // would but without a hard-edged rectangle.
    const wash = this.add.graphics();
    wash.fillGradientStyle(0x1a1008, 0x1a1008, 0x1a1008, 0x1a1008, 0.55, 0.55, 0, 0);
    wash.fillRect(0, 0, GAME_WIDTH, 520);

    ensureAmbientMusic(this, this.settings.musicMuted);

    // Music toggle, top-right — the only audio the Menu itself ever plays is this ambient loop
    // (no SFX, no haptics happen outside a run), so this icon controls Music specifically rather
    // than a combined "everything" mute; SFX and Haptics have their own toggles in the in-run
    // Pause menu, where they're actually relevant. Lets a player silence the music before ever
    // tapping Play, not only from inside a run's pause menu.
    this.muteIcon = createIconButton(this, GAME_WIDTH - 34, 34, this.settings.musicMuted ? 'speakerOff' : 'speakerOn', {
      radius: 19,
      depth: 50,
      onTap: () => {
        const nextMuted = !this.settings.musicMuted;
        this.settings.setMusicMuted(nextMuted);
        setMusicMuted(nextMuted);
        this.muteIcon.setIcon(nextMuted ? 'speakerOff' : 'speakerOn');
      },
    });
    // createIconButton/createButton deliberately don't add their own container to the scene (see
    // uiKit's doc comment) — every top-level use here has to do it itself, exactly once.
    this.add.existing(this.muteIcon.container);

    this.add
      .text(GAME_WIDTH / 2, 108, '🐱 Cat-astrophe', {
        fontFamily: FONT_FAMILY,
        fontSize: '40px',
        fontStyle: '800',
        color: '#fff6e8',
        stroke: '#4a2c0d',
        strokeThickness: 4,
      })
      .setOrigin(0.5)
      .setShadow(0, 5, 'rgba(20,12,4,0.45)', 8, false, true);

    const chipLabels = [`🏅 ${score.best}`, `🐟 ${currency.balance}`];
    if (streakResult.streak >= 2) {
      chipLabels.push(`🔥 ${streakResult.streak}`);
    }
    this.buildStatChips(chipLabels);

    if (streakResult.isNewDay) {
      this.time.delayedCall(500, () => {
        this.showDailyCalendar(streakResult.streak, streakResult.fishBonus);
      });
    }

    this.add.existing(
      createButton(this, GAME_WIDTH / 2, 250, '▶  Play', THEME.primary, {
        fontSize: 21,
        minWidth: 220,
        depth: 10,
        onTap: () => this.onMenuButtonTap(() => this.startGame('normal')),
      }).container,
    );

    const dailyLabel = daily.playedToday
      ? `📅 Daily: ${modifier.name}  (best ${daily.bestScoreToday})`
      : `📅 Daily: ${modifier.name}`;
    this.add.existing(
      createButton(this, GAME_WIDTH / 2, 308, dailyLabel, THEME.info, {
        fontSize: 15,
        minWidth: 220,
        depth: 10,
        onTap: () => this.onMenuButtonTap(() => this.startGame('daily')),
      }).container,
    );

    this.add.existing(
      createButton(this, GAME_WIDTH / 2, 366, '🌙  Zen Mode', THEME.calm, {
        fontSize: 19,
        minWidth: 220,
        depth: 10,
        onTap: () => this.onMenuButtonTap(() => this.startGame('zen')),
      }).container,
    );

    this.add.existing(
      createButton(this, GAME_WIDTH / 2, 424, '🏆  Leaderboard', THEME.gold, {
        fontSize: 19,
        minWidth: 220,
        depth: 10,
        onTap: () => this.onMenuButtonTap(() => this.toggleLeaderboard(true)),
      }).container,
    );

    this.add.existing(
      createButton(this, GAME_WIDTH / 2, 482, '🏪  Store', THEME.gold, {
        fontSize: 19,
        minWidth: 220,
        depth: 10,
        onTap: () => this.onMenuButtonTap(() => this.toggleStore(true)),
      }).container,
    );

    this.add.existing(
      createButton(this, GAME_WIDTH / 2, 540, '📋  Missions', THEME.info, {
        fontSize: 19,
        minWidth: 220,
        depth: 10,
        onTap: () => this.onMenuButtonTap(() => this.toggleMissions(true)),
      }).container,
    );

    this.buildHeroShowcase();
    this.buildMysteryBoxButton();

    // Android-app-only — see MonetizationSystem's class doc for why the web build never shows
    // ads at all, meaning there's nothing to remove here. Starts hidden: whether to show it
    // depends on isNative (known immediately) *and* whether Remove Ads was already bought, which
    // isn't known until monetization.initialize() resolves — awaited below rather than assumed.
    this.removeAdsLink = this.add
      .text(
        GAME_WIDTH / 2 - 75,
        GAME_HEIGHT - 110,
        '🚫 Remove Ads',
        bodyTextStyle({ fontSize: '13px', color: '#f2e6d3' }),
      )
      .setOrigin(0.5)
      .setInteractive({ useHandCursor: true })
      .setVisible(false);
    this.removeAdsLink.on('pointerdown', () => this.purchaseRemoveAds());

    this.restorePurchaseLink = this.add
      .text(
        GAME_WIDTH / 2 + 75,
        GAME_HEIGHT - 110,
        'Restore purchase',
        bodyTextStyle({ fontSize: '13px', color: '#f2e6d3' }),
      )
      .setOrigin(0.5)
      .setInteractive({ useHandCursor: true })
      .setVisible(false);
    this.restorePurchaseLink.on('pointerdown', () => this.restorePurchase());

    if (monetization.isNative) {
      void monetization.initialize().then(() => {
        // The player could have backed out to a run and back, or the scene could have been torn
        // down entirely, by the time this resolves — never touch a dead scene's game objects.
        if (!this.scene.isActive()) {
          return;
        }
        // Remove Ads hidden for v1.0 until RevenueCat is fully integrated.
        const stillNeeded = false; // !monetization.hasRemovedAds;
        this.removeAdsLink?.setVisible(stillNeeded);
        this.restorePurchaseLink?.setVisible(stillNeeded);
      });
    }

    // Secondary maintenance actions, deliberately low-key (plain text, no button chrome) so they
    // don't compete with Play/Daily/Zen/Leaderboard — this is a stopgap for real cloud save
    // (needs the native wrapping this project hasn't done yet), not a headline feature.
    const backupLink = this.add
      .text(GAME_WIDTH / 2 - 70, GAME_HEIGHT - 85, '💾 Backup', bodyTextStyle({ fontSize: '13px', color: '#f2e6d3' }))
      .setOrigin(0.5)
      .setInteractive({ useHandCursor: true });
    backupLink.on('pointerdown', () => this.backupProgress());

    const restoreLink = this.add
      .text(
        GAME_WIDTH / 2 + 70,
        GAME_HEIGHT - 85,
        '📥 Restore',
        bodyTextStyle({ fontSize: '13px', color: '#f2e6d3' }),
      )
      .setOrigin(0.5)
      .setInteractive({ useHandCursor: true });
    restoreLink.on('pointerdown', () => this.restoreProgress());

    // Required reading for a Play Store listing, not just a submission-time URL — the policy
    // needs to be reachable from inside the app too. Opens in a new tab so the running game
    // (and anything mid-round) isn't disrupted by navigating away from it.
    const tosLink = this.add
      .text(GAME_WIDTH / 2 - 50, GAME_HEIGHT - 60, 'Terms of Service', bodyTextStyle({ fontSize: '12px', color: '#e6d8c0' }))
      .setOrigin(0.5)
      .setInteractive({ useHandCursor: true });
    tosLink.on('pointerdown', () => window.open(publicPageUrl('/terms.html'), '_blank', 'noopener'));

    const privacyLink = this.add
      .text(GAME_WIDTH / 2 + 50, GAME_HEIGHT - 60, 'Privacy Policy', bodyTextStyle({ fontSize: '12px', color: '#e6d8c0' }))
      .setOrigin(0.5)
      .setInteractive({ useHandCursor: true });
    privacyLink.on('pointerdown', () => window.open(publicPageUrl('/privacy.html'), '_blank', 'noopener'));

    this.add
      .text(
        GAME_WIDTH / 2,
        GAME_HEIGHT - 40,
        'Drop cats. Merge cats. Try not to cat-astrophe.',
        bodyTextStyle({ fontSize: '13px', color: '#f2e6d3' }),
      )
      .setOrigin(0.5);

    this.leaderboardContainer = this.buildLeaderboardOverlay();
    setContainerInteractive(this.leaderboardContainer, false);

    this.storeContainer = this.buildStoreOverlay();
    setContainerInteractive(this.storeContainer, false);

    this.missionsContainer = this.buildMissionsOverlay();
    // Leaderboard and Store both start hidden (setVisible(false) inside their builders); this one
    // never did — it was built tap-disabled but fully *visible*, so every menu load opened with an
    // undismissable Missions popup covering the buttons (its X/GO! couldn't be tapped, and taps
    // fell through to whatever was underneath).
    this.missionsContainer.setVisible(false);
    this.missionsOpen = false;
    setContainerInteractive(this.missionsContainer, false);
  }

  /** Small side-by-side "stat chip" pills (Best Score, Fish, and a streak once there is one)
   * rather than one plain line of text — reads as a mini dashboard instead of a caption, and
   * gives the Fish balance its own visual weight now that it's a real spendable currency. */
  private buildStatChips(labels: string[]) {
    const y = 158;
    const chipH = 30;
    const gap = 10;

    const makeChip = (label: string, cx: number) => {
      const text = this.add
        .text(0, 0, label, bodyTextStyle({ fontSize: '14px', fontStyle: '700', color: '#4a2c0d' }))
        .setOrigin(0.5);
      const w = text.width + 26;
      const bg = this.add.graphics();
      bg.fillStyle(0xfff6e8, 0.92);
      bg.fillRoundedRect(-w / 2, -chipH / 2, w, chipH, chipH / 2);
      bg.lineStyle(1.5, 0xb69c73, 0.8);
      bg.strokeRoundedRect(-w / 2 + 0.75, -chipH / 2 + 0.75, w - 1.5, chipH - 1.5, chipH / 2 - 0.75);
      this.add.container(cx, y, [bg, text]);
    };

    // Measure every chip first (a throwaway probe Text is the simplest way to get real rendered
    // width before committing to a layout) so the whole row can be centered as one unit rather
    // than guessing fixed offsets — needed now that the chip count varies (2 normally, 3 once a
    // streak exists).
    const widths = labels.map((label) => {
      const probe = this.add.text(0, 0, label, { fontSize: '14px', fontStyle: '700' }).setVisible(false);
      const w = probe.width + 26;
      probe.destroy();
      return w;
    });

    const totalW = widths.reduce((sum, w) => sum + w, 0) + gap * (labels.length - 1);
    let cursor = GAME_WIDTH / 2 - totalW / 2;
    labels.forEach((label, i) => {
      const cx = cursor + widths[i] / 2;
      makeChip(label, cx);
      cursor += widths[i] + gap;
    });
  }

  /** Copies a portable backup code to the clipboard — see saveBackup.ts for why this exists
   * instead of a real cloud save. */
  private async backupProgress() {
    const code = exportSaveData();
    if (!code) {
      this.showToast('Nothing to back up yet — play a round first!');
      return;
    }
    try {
      await navigator.clipboard.writeText(code);
      this.showToast('Copied! Paste it somewhere safe.');
    } catch {
      this.showToast('Could not copy — try again.');
    }
  }

  /** Buys the "remove_ads" one-time product — see MonetizationSystem for the actual RevenueCat
   * call. A cancelled purchase sheet resolves `false` here same as a real failure; either way
   * there's nothing more specific worth telling the player than "it didn't go through." */
  private async purchaseRemoveAds() {
    const bought = await monetization.purchaseRemoveAds();
    if (bought) {
      this.showToast('Ads removed — thank you! 💛');
      this.removeAdsLink?.setVisible(false);
      this.restorePurchaseLink?.setVisible(false);
    }
  }

  /** Recovers a prior Remove Ads purchase after a reinstall or new device — RevenueCat ties the
   * entitlement to the player's Google account, not this device's storage, so this is the
   * intended recovery path rather than anything Backup/Restore's save-data code touches. */
  private async restorePurchase() {
    const restored = await monetization.restorePurchases();
    this.showToast(restored ? 'Purchase restored!' : 'No previous purchase found.');
    if (restored) {
      this.removeAdsLink?.setVisible(false);
      this.restorePurchaseLink?.setVisible(false);
    }
  }

  /** window.prompt/alert rather than a custom Phaser text-input UI — Phaser has no native text
   * field, and these work everywhere without building one just for this stopgap feature. */
  private restoreProgress() {
    const code = window.prompt('Paste your backup code:');
    if (!code) {
      return;
    }
    if (importSaveData(code)) {
      window.alert('Restored! Reloading…');
      window.location.reload();
    } else {
      this.showToast("That code didn't look right.");
    }
  }

  private showToast(message: string) {
    const toast = this.add
      .text(
        GAME_WIDTH / 2,
        GAME_HEIGHT - 100,
        message,
        bodyTextStyle({
          fontSize: '13px',
          color: '#fff6e8',
          backgroundColor: '#3a2b22',
          padding: { x: 12, y: 6 },
          align: 'center',
          wordWrap: { width: GAME_WIDTH - 60 },
        }),
      )
      .setOrigin(0.5)
      .setAlpha(0);

    this.tweens.add({
      targets: toast,
      alpha: 1,
      duration: 200,
      onComplete: () => {
        this.tweens.add({ targets: toast, alpha: 0, duration: 400, delay: 1600, onComplete: () => toast.destroy() });
      },
    });
  }

  private startGame(mode: GameMode) {
    this.scene.start('Game', { mode });
  }

  private onMenuButtonTap(action: () => void) {
    // Missions included: the menu buttons underneath stay interactive while a popup is up, so
    // without this a tap that lands on one of them (a "GO!" that missed, say) opens the Store or
    // starts a run from behind the popup.
    if (this.leaderboardContainer?.visible || this.storeContainer?.visible || this.missionsOpen) {
      return;
    }
    action();
  }

  /**
   * Shows off the player's own best-ever cat in the open space below the menu buttons — the
   * title screen used to be just a logo and a button stack with no personality of its own, and
   * no reason to look twice before tapping Play. A brand-new player with nothing discovered yet
   * still sees the Kitten here (CollectionSystem.highestDiscoveredLevel defaults to 1), so the
   * spot is never empty.
   */
  private mysteryBoxBtn?: { container: Phaser.GameObjects.Container; setLabel: (s: string) => void };

  private buildMysteryBoxButton() {
    const lastClaimed = parseInt(localStorage.getItem('mystery_box_last_claimed') || '0', 10);
    const cooldownMs = 4 * 60 * 60 * 1000;
    const now = Date.now();
    const ready = now - lastClaimed >= cooldownMs;

    if (ready) {
      this.mysteryBoxBtn = createButton(this, 90, 34, '🎁 FREE BOX!', THEME.info, {
        fontSize: 14,
        minWidth: 140,
        depth: 20,
        onTap: () => this.openMysteryBox(),
      });
      this.add.existing(this.mysteryBoxBtn.container);

      // Bounce animation to grab attention (FOMO)
      this.tweens.add({
        targets: this.mysteryBoxBtn.container,
        scaleX: 1.05,
        scaleY: 1.05,
        duration: 800,
        yoyo: true,
        repeat: -1,
      });
    } else {
      const remainingMs = cooldownMs - (now - lastClaimed);
      this.mysteryBoxBtn = createButton(this, 90, 34, this.formatTime(remainingMs), THEME.info, {
        fontSize: 14,
        minWidth: 140,
        depth: 20,
        onTap: () => this.showToast('Box is still locked!'),
      });
      this.add.existing(this.mysteryBoxBtn.container);
      this.mysteryBoxBtn.container.setAlpha(0.7);

      this.time.addEvent({
        delay: 1000,
        loop: true,
        callback: () => {
          const currentRemaining = cooldownMs - (Date.now() - lastClaimed);
          if (currentRemaining <= 0) {
            this.scene.restart();
          } else if (this.mysteryBoxBtn) {
            this.mysteryBoxBtn.setLabel(this.formatTime(currentRemaining));
          }
        },
      });
    }
  }

  private formatTime(ms: number) {
    const h = Math.floor(ms / (1000 * 60 * 60));
    const m = Math.floor((ms % (1000 * 60 * 60)) / (1000 * 60));
    return `🎁 in ${h}h ${m}m`;
  }

  private openMysteryBox() {
    localStorage.setItem('mystery_box_last_claimed', Date.now().toString());
    const roll = Math.random();
    let reward = '';
    
    if (roll < 0.5) {
      const currencySystem = new CurrencySystem();
      currencySystem.add(50);
      reward = '50 Fish! 🐟';
    } else if (roll < 0.8) {
      const store = new StoreSystem();
      store.addCatnip(1);
      reward = '1x Catnip! ⏪';
    } else {
      const store = new StoreSystem();
      store.addLaserPointer(1);
      reward = '1x Laser! ⚡';
    }

    this.showToast(`Box opened: ${reward}`);
    this.time.delayedCall(1500, () => this.scene.restart());
  }

  private buildHeroShowcase() {
    const collection = new CollectionSystem();
    const heroLevel = collection.highestDiscoveredLevel();
    const heroData = getCatData(heroLevel);
    const heroTheme = new CosmeticsSystem().getSelectedThemeId();
    const centerX = GAME_WIDTH / 2;
    // Sits in the gap between the Missions button (y~540) and the bottom link row (y~785) — it was
    // 250px tall and centered on y=630 back when Leaderboard was the last button, which now puts
    // it underneath Store and Missions.
    const centerY = 664;
    const targetHeight = 120;

    // A soft glass "shelf" behind the portrait — grounds it against the busy room art the same
    // way the wash does for the button column above, so the showcase reads as one designed unit.
    createPanel(this, centerX, centerY, 220, 180, { radius: 28, fill: 0xfff6e8, fillAlpha: 0.16, depth: 0 });

    const portrait = this.add.image(centerX, centerY, portraitTextureKeyForLevel(heroLevel, heroTheme));
    const scale = targetHeight / portrait.height;
    portrait.setScale(scale * 0.5).setAlpha(0);
    portrait.setDepth(1);

    const caption = this.add
      .text(
        centerX,
        centerY + targetHeight / 2 + 17,
        `Your best: ${heroData.name}`,
        bodyTextStyle({ fontSize: '14px', fontStyle: '700', color: '#fff6e8' }),
      )
      .setOrigin(0.5)
      .setAlpha(0)
      .setShadow(0, 2, 'rgba(0,0,0,0.5)', 3, false, true)
      .setDepth(1);

    // A bounce-in entrance rather than just appearing — the one bit of "ta-da" this screen gets,
    // since it's the first thing a player sees every single session.
    this.tweens.add({
      targets: portrait,
      scaleX: scale,
      scaleY: scale,
      alpha: 1,
      duration: 520,
      delay: 150,
      ease: 'Back.easeOut',
      onComplete: () => {
        // Gentle continuous bob once settled — makes the title screen read as alive rather than
        // a static poster, without competing with the buttons above for attention.
        this.tweens.add({
          targets: portrait,
          y: centerY - 10,
          duration: 1400,
          yoyo: true,
          repeat: -1,
          ease: 'Sine.easeInOut',
        });
      },
    });
    this.tweens.add({ targets: caption, alpha: 1, duration: 400, delay: 500 });
  }

  private toggleLeaderboard(visible: boolean, fromBackButton = false) {
    this.leaderboardContainer.setVisible(visible);
    // See setContainerInteractive's doc comment — setVisible alone doesn't disable input on an
    // overlay's interactive children (the close icon, the share icon).
    setContainerInteractive(this.leaderboardContainer, visible);
    if (visible) {
      this.pushModalHistoryEntry();
    } else if (!fromBackButton) {
      this.consumeModalHistoryEntry();
    }
  }

  private pushModalHistoryEntry() {
    if (this.modalHistoryDepth === 0) {
      window.history.pushState({ catAstropheModal: true }, '');
    }
    this.modalHistoryDepth += 1;
  }

  private consumeModalHistoryEntry() {
    if (this.modalHistoryDepth === 0) return;
    this.modalHistoryDepth -= 1;
    if (this.modalHistoryDepth === 0) {
      window.history.back();
    }
  }

  private handleBackButton = () => {
    if (!this.scene.isActive()) return;
    if (this.leaderboardContainer?.visible) {
      this.toggleLeaderboard(false, true);
    }
    if (this.storeContainer?.visible) {
      this.toggleStore(false, true);
    }
    if (this.missionsOpen) {
      this.toggleMissions(false, true);
    }
    this.modalHistoryDepth = 0;
  };

  private buildLeaderboardOverlay(): Phaser.GameObjects.Container {
    const centerX = GAME_WIDTH / 2;
    const centerY = GAME_HEIGHT / 2;
    const bg = this.add.rectangle(0, 0, GAME_WIDTH, GAME_HEIGHT, 0x000000, 0.75).setOrigin(0, 0);

    const panel = createPanel(this, centerX, centerY, 340, 470, { radius: 28 });

    const title = this.add
      .text(centerX, centerY - 208, '🏆 Top Runs', {
        fontFamily: FONT_FAMILY,
        fontSize: '22px',
        fontStyle: '800',
        color: '#3a2b22',
      })
      .setOrigin(0.5);

    const entries = new LeaderboardSystem().getTop();

    // Top-right corner icon rather than a bottom text button — matches how every modern modal
    // dismisses (X in the corner), and frees the bottom of the panel entirely.
    const closeIcon = createIconButton(this, centerX + 148, centerY - 208, 'close', {
      radius: 16,
      theme: 'light',
      onTap: () => this.toggleLeaderboard(false),
    });

    // Shares the player's own #1 run as a brag — there's no real global leaderboard to share *to*
    // yet (see the local-only note in LeaderboardSystem), just this player's own best.
    const shareIcon = this.add
      .text(centerX + 100, centerY - 208, '📤', { fontSize: '19px' })
      .setOrigin(0.5)
      .setInteractive({ useHandCursor: true });
    shareIcon.on('pointerdown', () => this.shareLeaderboardBest(entries));

    const rows: Phaser.GameObjects.GameObject[] = [];
    if (entries.length === 0) {
      rows.push(
        this.add
          .text(
            centerX,
            centerY - 30,
            'No runs yet — play a round!',
            bodyTextStyle({ fontSize: '15px', color: '#6f6152' }),
          )
          .setOrigin(0.5),
      );
    } else {
      const rankColors = [0xffe6a0, 0xe8e8e8, 0xe0b088]; // gold/silver/bronze row tint for the top 3
      entries.forEach((entry, i) => {
        const rowY = centerY - 155 + i * 38;
        const rowW = 296;
        const rowH = 32;
        const rowBg = this.add.graphics();
        rowBg.fillStyle(i < 3 ? rankColors[i] : 0xf3ead8, i < 3 ? 0.85 : 0.6);
        rowBg.fillRoundedRect(centerX - rowW / 2, rowY - rowH / 2, rowW, rowH, 12);
        rows.push(rowBg);

        const badge = this.add.graphics();
        badge.fillStyle(i < 3 ? rankColors[i] : 0xd9c8a8, 1);
        badge.fillCircle(centerX - rowW / 2 + 20, rowY, 13);
        badge.lineStyle(1.5, 0xb8860b, i < 3 ? 0.9 : 0.4);
        badge.strokeCircle(centerX - rowW / 2 + 20, rowY, 13);
        rows.push(badge);

        rows.push(
          this.add
            .text(centerX - rowW / 2 + 20, rowY, `${i + 1}`, {
              fontFamily: FONT_FAMILY,
              fontSize: '13px',
              fontStyle: '800',
              color: '#3a2b22',
            })
            .setOrigin(0.5),
        );

        const modeTag = entry.mode === 'daily' ? ' (daily)' : entry.mode === 'challenge' ? ' (challenge)' : '';
        rows.push(
          this.add
            .text(
              centerX - rowW / 2 + 42,
              rowY,
              `${entry.score} — ${entry.catName}${modeTag}`,
              bodyTextStyle({ fontSize: '14px', fontStyle: '700', color: '#3a2b22' }),
            )
            .setOrigin(0, 0.5),
        );
      });
    }

    const container = this.add.container(0, 0, [bg, panel, title, closeIcon.container, shareIcon, ...rows]);
    container.setDepth(1000);
    container.setVisible(false);
    return container;
  }

  /** Shares the player's own #1 local run as a brag — see the doc comment on the leaderboard's
   * share button for why this is "your best," not the leaderboard itself. Web Share API's native
   * sheet already lists WhatsApp/X/Facebook/etc. on a real phone, so unlike Game Over's dedicated
   * per-platform icon row (there's real spare room there), this stays a single button here where
   * the panel is already tight on vertical space. */
  private async shareLeaderboardBest(entries: LeaderboardEntry[]) {
    if (entries.length === 0) {
      this.showToast('Play a round first — nothing to share yet!');
      return;
    }
    const best = entries[0];
    const modeTag = best.mode === 'daily' ? ' (Daily Challenge)' : best.mode === 'challenge' ? ' (Friend Challenge)' : '';
    const result = await shareViaWebShare({
      title: 'Cat-astrophe',
      text: `My top run in Cat-astrophe: ${best.score} points as a ${best.catName}${modeTag}! 🐱 Can you beat me?`,
      url: window.location.href,
    });
    if (result === 'copied') {
      this.showToast('Copied to clipboard!');
    } else if (result === 'failed') {
      this.showToast('Could not share right now.');
    }
  }

  private toggleStore(visible: boolean, fromBackButton = false) {
    this.storeContainer.setVisible(visible);
    setContainerInteractive(this.storeContainer, visible);
    if (visible) {
      this.pushModalHistoryEntry();
    } else if (!fromBackButton) {
      this.consumeModalHistoryEntry();
    }
  }

  private buildStoreOverlay(): Phaser.GameObjects.Container {
    const centerX = GAME_WIDTH / 2;
    const centerY = GAME_HEIGHT / 2;
    const bg = this.add.rectangle(0, 0, GAME_WIDTH, GAME_HEIGHT, 0x000000, 0.65).setOrigin(0, 0);
    const panel = createPanel(this, centerX, centerY, 320, 400, { radius: 24, fill: 0xfff8ee });

    const title = this.add
      .text(centerX, centerY - 150, 'STORE', {
        fontFamily: FONT_FAMILY,
        fontSize: '24px',
        color: '#b84a26',
        fontStyle: '800',
      })
      .setOrigin(0.5);

    const closeIcon = createIconButton(this, centerX + 120, centerY - 150, 'close', { onTap: () => this.toggleStore(false) });
    
    const storeSystem = new StoreSystem();
    const currencySystem = new CurrencySystem();

    const fishBalance = this.add.text(centerX, centerY - 110, `🐟 Balance: ${currencySystem.balance}`, bodyTextStyle({ fontSize: '18px', fontStyle: '800', color: '#3a2b22' })).setOrigin(0.5);

    const refreshBalance = () => {
      fishBalance.setText(`🐟 Balance: ${currencySystem.balance}`);
    };

    const elements = [bg, panel, title, closeIcon.container, fishBalance];

    const createStoreItem = (y: number, name: string, description: string, cost: number, onBuy: () => void) => {
      const rowBg = createPanel(this, centerX, y, 280, 80, { radius: 12, fill: 0xfcefdc });
      const nameText = this.add.text(centerX - 120, y - 15, name, bodyTextStyle({ fontSize: '18px', fontStyle: '800', color: '#b84a26' }));
      const descText = this.add.text(centerX - 120, y + 10, description, bodyTextStyle({ fontSize: '12px', color: '#8a7c63' }));
      
      const buyBtn = createButton(this, centerX + 90, y, `${cost} 🐟`, THEME.info, {
        fontSize: 14,
        minWidth: 80,
        onTap: () => {
          if (currencySystem.spend(cost)) {
            onBuy();
            refreshBalance();
            this.showToast(`Bought ${name}!`);
          } else {
            this.showToast('Not enough Fish!');
          }
        }
      });
      return [rowBg, nameText, descText, buyBtn.container];
    };

    elements.push(...createStoreItem(centerY - 20, 'Catnip (Undo)', 'Undo your last drop', 100, () => storeSystem.addCatnip(1)));
    elements.push(...createStoreItem(centerY + 80, 'Laser Pointer', 'Destroy any one cat', 250, () => storeSystem.addLaserPointer(1)));

    const container = this.add.container(0, 0, elements);
    container.setDepth(1000);
    container.setVisible(false);
    return container;
  }

  /** Tracked separately from the container's `.visible`: the fade-out below keeps the container
   * visible for ~150ms after "closed", so guarding on `.visible` would let a second close (a
   * double-tap, or the back-button handler) slip through mid-fade and consume a history entry
   * twice. */
  private missionsOpen = false;

  private toggleMissions(visible: boolean, fromBackButton = false) {
    if (visible === this.missionsOpen) return;
    this.missionsOpen = visible;

    if (visible) {
      this.pushModalHistoryEntry();
    } else if (!fromBackButton) {
      this.consumeModalHistoryEntry();
    }

    setContainerInteractive(this.missionsContainer, visible);
    this.tweens.killTweensOf(this.missionsContainer);

    if (visible) {
      this.missionsContainer.setVisible(true);
      this.missionsContainer.setAlpha(0);
      this.tweens.add({ targets: this.missionsContainer, alpha: 1, duration: 200, ease: 'Sine.easeOut' });
    } else {
      this.tweens.add({
        targets: this.missionsContainer,
        alpha: 0,
        duration: 150,
        ease: 'Sine.easeIn',
        // Actually hide it once faded — alpha 0 alone leaves an invisible-but-present container.
        onComplete: () => this.missionsContainer.setVisible(false),
      });
    }
  }

  private buildMissionsOverlay(): Phaser.GameObjects.Container {
    const centerX = GAME_WIDTH / 2;
    const centerY = GAME_HEIGHT / 2;
    const bg = this.add.rectangle(0, 0, GAME_WIDTH, GAME_HEIGHT, 0x000000, 0.65).setOrigin(0, 0);
    const panel = createPanel(this, centerX, centerY, 320, 360, { radius: 24, fill: 0xfff8ee });

    const title = this.add
      .text(centerX, centerY - 130, 'MISSIONS', {
        fontFamily: FONT_FAMILY,
        fontSize: '24px',
        color: '#b84a26',
        fontStyle: '800',
      })
      .setOrigin(0.5);

    const closeIcon = createIconButton(this, centerX + 120, centerY - 130, 'close', { onTap: () => this.toggleMissions(false) });
    
    const elements = [bg, panel, title, closeIcon.container];

    const quests = new QuestSystem().getTodaysQuests();
    
    quests.forEach((q, i) => {
      const y = centerY - 50 + (i * 90);
      const rowBg = createPanel(this, centerX, y, 280, 80, { radius: 12, fill: 0xfcefdc });
      
      const nameText = this.add.text(centerX - 120, y - 20, `${q.icon} ${q.name}`, bodyTextStyle({ fontSize: '18px', fontStyle: '800', color: '#b84a26' }));
      const descText = this.add.text(centerX - 120, y + 5, q.description, bodyTextStyle({ fontSize: '11px', color: '#8a7c63' }));
      const progText = this.add.text(centerX - 120, y + 20, q.completed ? '✅ Done' : `Progress: ${q.progress}/${q.target}`, bodyTextStyle({ fontSize: '11px', color: '#b84a26', fontStyle: '800' }));
      
      // "Claimed" is wider than "GO!" — at the old minWidth/x it hung over the card's right edge.
      const goBtn = createButton(this, centerX + 84, y, q.completed ? 'Claimed' : 'GO!', q.completed ? THEME.calm : THEME.info, {
        fontSize: q.completed ? 12 : 14,
        minWidth: q.completed ? 64 : 70,
        onTap: () => {
          if (!q.completed) {
            this.toggleMissions(false);
            this.startGame('normal');
          }
        }
      });
      if (q.completed) goBtn.container.setAlpha(0.5);
      
      elements.push(rowBg, nameText, descText, progText, goBtn.container);
    });

    const c = this.add.container(0, 0, elements);
    c.setDepth(1000);
    return c;
  }

  private showDailyCalendar(streak: number, reward: number) {
    if (this.dailyCalendarContainer) {
      this.dailyCalendarContainer.destroy();
    }

    const centerX = GAME_WIDTH / 2;
    const centerY = GAME_HEIGHT / 2;
    const bg = this.add.rectangle(0, 0, GAME_WIDTH, GAME_HEIGHT, 0x000000, 0.75).setOrigin(0, 0);
    const panel = createPanel(this, centerX, centerY, 320, 500, { radius: 24, fill: 0xfff8ee });

    const title = this.add
      .text(centerX, centerY - 200, 'DAILY REWARD', {
        fontFamily: FONT_FAMILY,
        fontSize: '24px',
        color: '#5a9c3f',
        fontStyle: '800',
      })
      .setOrigin(0.5);

    const elements = [bg, panel, title];

    for (let i = 1; i <= 7; i++) {
      const isToday = i === Math.min(streak, 7);
      const isPast = i < Math.min(streak, 7);
      
      const y = centerY - 140 + (i - 1) * 45;
      const rowBg = createPanel(this, centerX, y, 260, 40, { radius: 10, fill: isToday ? 0xd0f0c0 : (isPast ? 0xe0e0e0 : 0xfcefdc) });
      
      const dayText = this.add.text(centerX - 100, y, `Day ${i}`, bodyTextStyle({ fontSize: '16px', fontStyle: '800', color: isPast ? '#999' : '#3a2b22' })).setOrigin(0, 0.5);
      
      // Matches StreakSystem's real payout (streak day * FISH_PER_DAY, capped at day 7) — Day 7
      // used to read "Skin Unlock!", a reward that never existed (no skins ship), while the
      // player was actually paid 35 Fish.
      const rewardTextStr = `+${i * 5} 🐟`;

      const rewardText = this.add.text(centerX + 100, y, isPast ? '✅' : rewardTextStr, bodyTextStyle({ fontSize: '16px', fontStyle: '800', color: isPast ? '#5a9c3f' : '#b84a26' })).setOrigin(1, 0.5);
      
      elements.push(rowBg, dayText, rewardText);
    }

    const claimBtn = createButton(this, centerX, centerY + 200, 'Claim', THEME.info, {
      minWidth: 200,
      onTap: () => {
        this.dailyCalendarContainer.destroy();
        this.consumeModalHistoryEntry();
        this.showToast(`Claimed ${reward} 🐟!`);
      }
    });
    elements.push(claimBtn.container);

    this.dailyCalendarContainer = this.add.container(0, 0, elements);
    this.dailyCalendarContainer.setDepth(2000); // above everything
    setContainerInteractive(this.dailyCalendarContainer, true);
    this.pushModalHistoryEntry();
  }
}
