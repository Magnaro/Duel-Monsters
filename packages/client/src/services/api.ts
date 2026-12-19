import type {
  AuthUser,
  CardSummary,
  ChampionCollectionItem,
  ChampionStatus,
  ChampionWeeklyRanking,
  DeckData,
  DeckValidationResult,
  FormatId,
  FormatInfo,
  GameMode,
  MatchMode,
  PackCardReveal,
  RoomSummary,
  StarterDeckOption,
} from '@yugi/shared';

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const token = localStorage.getItem('yugi_token');
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const resp = await fetch(url, {
    ...init,
    headers,
    credentials: 'include',
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error((data as { error?: string }).error || `HTTP ${resp.status}`);
  }
  return data as T;
}

export const api = {
  getMe: () => requestJson<{ user: AuthUser; token: string }>('/api/auth/me'),
  login: (username: string, password: string) =>
    requestJson<{ user: AuthUser; token: string }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),
  register: (username: string, password: string, nickname: string) =>
    requestJson<{ user: AuthUser; token: string }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username, password, nickname }),
    }),
  logout: () => requestJson<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),

  getFormats: () => requestJson<{ formats: FormatInfo[] }>('/api/formats'),

  searchCards: (params: {
    q?: string;
    format?: FormatId;
    typeMask?: number;
    attribute?: number;
    level?: number;
    limit?: number;
    offset?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params.q) qs.set('q', params.q);
    if (params.format) qs.set('format', params.format);
    if (params.typeMask) qs.set('typeMask', String(params.typeMask));
    if (params.attribute) qs.set('attribute', String(params.attribute));
    if (params.level) qs.set('level', String(params.level));
    if (params.limit) qs.set('limit', String(params.limit));
    if (params.offset) qs.set('offset', String(params.offset));
    return requestJson<{ total: number; cards: CardSummary[] }>(`/api/cards/search?${qs.toString()}`);
  },

  getCardsBatch: (ids: number[], format: FormatId) => {
    const unique = Array.from(new Set(ids.filter((x) => x > 0)));
    if (unique.length === 0) return Promise.resolve({ cards: [] as CardSummary[] });
    return requestJson<{ cards: CardSummary[] }>(
      `/api/cards/batch?ids=${unique.join(',')}&format=${encodeURIComponent(format)}`
    );
  },

  listDecks: (gameMode: GameMode = 'standard') =>
    requestJson<{ decks: DeckData[] }>(`/api/decks?gameMode=${encodeURIComponent(gameMode)}`),
  saveDeck: (deck: DeckData) =>
    requestJson<{ deck: DeckData; validation: DeckValidationResult }>('/api/decks', {
      method: 'POST',
      body: JSON.stringify(deck),
    }),
  deleteDeck: (id: string, gameMode?: GameMode) =>
    requestJson<{ deleted: boolean }>(
      `/api/decks/${encodeURIComponent(id)}${gameMode ? `?gameMode=${encodeURIComponent(gameMode)}` : ''}`,
      { method: 'DELETE' }
    ),
  importYdk: (ydk: string, format: FormatId, name?: string) =>
    requestJson<{ deck: DeckData; validation: DeckValidationResult }>('/api/decks/import-ydk', {
      method: 'POST',
      body: JSON.stringify({ ydk, format, name }),
    }),
  exportYdk: (deck: { name?: string; main: number[]; extra: number[]; side: number[] }) =>
    requestJson<{ ydk: string }>('/api/decks/export-ydk', {
      method: 'POST',
      body: JSON.stringify(deck),
    }),

  createRoom: (params: {
    name?: string;
    format?: FormatId;
    mode?: MatchMode;
    password?: string;
    gameMode?: GameMode;
  }) =>
    requestJson<{ room: RoomSummary }>('/api/rooms', {
      method: 'POST',
      body: JSON.stringify(params),
    }),

  getChampionStatus: () => requestJson<{ status: ChampionStatus }>('/api/champion/status'),
  getChampionStarters: () => requestJson<{ starters: StarterDeckOption[] }>('/api/champion/starters'),
  chooseChampionStarter: (starterId: string) =>
    requestJson<{ status: ChampionStatus; deck: DeckData; pack: PackCardReveal[] }>('/api/champion/choose-starter', {
      method: 'POST',
      body: JSON.stringify({ starterId }),
    }),
  claimChampionDailyPack: () =>
    requestJson<{ status: ChampionStatus; pack: PackCardReveal[] }>('/api/champion/daily-pack', {
      method: 'POST',
    }),
  buyChampionPack: () =>
    requestJson<{ status: ChampionStatus; pack: PackCardReveal[] }>('/api/champion/buy-pack', {
      method: 'POST',
    }),
  claimChampionRewardPack: () =>
    requestJson<{ status: ChampionStatus; pack: PackCardReveal[] }>('/api/champion/claim-reward-pack', {
      method: 'POST',
    }),
  getChampionRanking: () => requestJson<ChampionWeeklyRanking>('/api/champion/ranking'),
  destroyChampionCard: (cardCode: number, quantity = 1) =>
    requestJson<{ status: ChampionStatus; collection: ChampionCollectionItem[] }>('/api/champion/destroy-card', {
      method: 'POST',
      body: JSON.stringify({ cardCode, quantity }),
    }),
  tradeUpChampionCards: (rarity: 'N' | 'R' | 'SR' | 'UR', cardCodes: number[]) =>
    requestJson<{
      status: ChampionStatus;
      collection: ChampionCollectionItem[];
      receivedCard: PackCardReveal;
    }>('/api/champion/trade-up', {
      method: 'POST',
      body: JSON.stringify({ rarity, cardCodes }),
    }),
  getChampionCollection: () =>
    requestJson<{ status: ChampionStatus; collection: ChampionCollectionItem[] }>('/api/champion/collection'),
};
