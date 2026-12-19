interface SoundManifest {
  music: string[];
  sfx: Array<{ name: string; url: string }>;
}

function shuffle<T>(arr: T[]): T[] {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

class SoundManager {
  private manifest: SoundManifest | null = null;
  private loadingPromise: Promise<SoundManifest> | null = null;

  private musicQueue: string[] = [];
  private musicAudio: HTMLAudioElement | null = null;
  private musicActive = false;
  private muted = localStorage.getItem('yugi_muted') === '1';

  private sfxVolume = Number(localStorage.getItem('yugi_vol_sfx') ?? 0.55);
  private musicVolume = Number(localStorage.getItem('yugi_vol_music') ?? 0.32);

  getMusicVolume(): number {
    return this.musicVolume;
  }

  setMusicVolume(v: number): void {
    this.musicVolume = Math.max(0, Math.min(1, v));
    localStorage.setItem('yugi_vol_music', String(this.musicVolume));
    if (this.musicAudio) {
      this.musicAudio.volume = this.musicVolume;
    }
  }

  getSfxVolume(): number {
    return this.sfxVolume;
  }

  setSfxVolume(v: number): void {
    this.sfxVolume = Math.max(0, Math.min(1, v));
    localStorage.setItem('yugi_vol_sfx', String(this.sfxVolume));
  }

  async loadManifest(): Promise<SoundManifest> {
    if (this.manifest) return this.manifest;
    if (!this.loadingPromise) {
      this.loadingPromise = fetch('/api/sounds/manifest')
        .then((r) => (r.ok ? (r.json() as Promise<SoundManifest>) : { music: [], sfx: [] }))
        .catch(() => ({ music: [], sfx: [] }))
        .then((m) => {
          this.manifest = m;
          return m;
        });
    }
    return this.loadingPromise;
  }

  isMuted(): boolean {
    return this.muted;
  }

  setMuted(next: boolean): void {
    this.muted = next;
    localStorage.setItem('yugi_muted', next ? '1' : '0');
    if (this.musicAudio) {
      this.musicAudio.muted = next;
      if (!next && this.musicActive && this.musicAudio.paused) {
        this.musicAudio.play().catch(() => {});
      }
    }
  }

  async startDuelMusic(): Promise<void> {
    this.musicActive = true;
    const manifest = await this.loadManifest();
    if (manifest.music.length === 0) return;
    if (this.musicAudio && !this.musicAudio.paused) return;
    this.playNextTrack(manifest.music);
  }

  stopDuelMusic(): void {
    this.musicActive = false;
    if (this.musicAudio) {
      this.musicAudio.pause();
      this.musicAudio.onended = null;
      this.musicAudio = null;
    }
  }

  private playNextTrack(allTracks: string[]): void {
    if (!this.musicActive || allTracks.length === 0) return;

    // Never repeat a track until all tracks in the playlist have been played
    if (this.musicQueue.length === 0) {
      this.musicQueue = shuffle(allTracks);
    }
    const nextUrl = this.musicQueue.shift()!;

    if (this.musicAudio) {
      this.musicAudio.pause();
      this.musicAudio.onended = null;
    }

    const audio = new Audio(nextUrl);
    audio.volume = this.musicVolume;
    audio.muted = this.muted;
    audio.onended = () => {
      if (this.musicActive) {
        this.playNextTrack(allTracks);
      }
    };
    this.musicAudio = audio;

    audio.play().catch(() => {
      // Browser blocked autoplay before user interaction -> resume on next click/tap
      const resume = () => {
        window.removeEventListener('pointerdown', resume);
        if (this.musicActive && this.musicAudio === audio) {
          audio.play().catch(() => {});
        }
      };
      window.addEventListener('pointerdown', resume, { once: true });
    });
  }

  async playSfx(query: string): Promise<void> {
    if (this.muted) return;
    const manifest = await this.loadManifest();
    if (manifest.sfx.length === 0) return;

    const qLower = query.toLowerCase();
    // Exact base name match first, then prefix/substring match (e.g. "deck_shuffle" matches _01, _02, _03)
    const exact = manifest.sfx.filter(
      (s) => s.name.replace(/\.[^.]+$/, '').toLowerCase() === qLower
    );
    const pool =
      exact.length > 0
        ? exact
        : manifest.sfx.filter((s) => s.name.toLowerCase().includes(qLower));

    if (pool.length === 0) return;
    const picked = pool[Math.floor(Math.random() * pool.length)];

    try {
      const audio = new Audio(picked.url);
      audio.volume = this.sfxVolume;
      audio.play().catch(() => {});
    } catch {
      // Ignore audio decode errors
    }
  }
}

export const soundManager = new SoundManager();
