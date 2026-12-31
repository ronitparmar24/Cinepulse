export type MediaType = 'movie' | 'tv';
export interface Title {
  id: string; source: 'demo' | 'tmdb'; mediaType: MediaType; title: string;
  overview: string; tagline: string; poster: string | null; backdrop: string | null;
  releaseDate: string | null; releaseDateSource?: 'fictional-demo-date' | 'tmdb-primary-release-date' | 'tmdb-first-air-date';
  /** The region requested from TMDB, not a guarantee that the returned date is a local theatrical date. */
  releaseDateRegion?: string | null;
  genres: string[]; runtime: number | null; seasons: number | null;
  status: 'upcoming' | 'released' | 'unknown'; voteAverage: number | null; voteCount: number;
  popularity: number | null; cast: {id?: number; name: string; character: string; profile: string | null}[];
  trailerKey: string | null; director: string | null; directorId?: number | null; budget: number | null; revenue: number | null;
  imdbId?: string | null;
  /** Series only: TMDB's run status (details responses only). */
  seriesStatus?: SeriesStatus | null;
}
export type SeriesStatus = 'returning' | 'ended' | 'canceled' | 'in-production' | 'planned';
export interface User {
  id: string;
  name: string;
  email: string;
  createdAt: string;
  isGoogle?: boolean;
  username?: string;
  displayName?: string | null;
  bio?: string | null;
  avatarUrl?: string | null;
  profileVisibility?: 'public' | 'followers_only' | 'private';
  isVerified?: boolean;
  favoriteTitleIds?: string[];
  region?: string;
  isSeed?: boolean;
  isAi?: boolean;
  /** Demo-crowd sample member (lib/demoCrowd.ts); always shown with a "Demo" label. */
  isDemo?: boolean;
  aiPersonaId?: string | null;
}
export interface LibraryEntry { title: Title; status: 'watchlist' | 'watching' | 'watched'; rating: number | null; updatedAt: string }
export interface Review {
  id: string;
  userId: string;
  name: string;
  titleId: string;
  titleName: string;
  body: string;
  rating: number | null;
  spoiler: boolean;
  kind: 'first-impression' | 'review';
  createdAt: string;
  isAi?: boolean;
  /** Demo-crowd sample member (lib/demoCrowd.ts); always shown with a "Demo" label. */
  isDemo?: boolean;
  isSeed?: boolean;
  aiPersonaId?: string | null;
  username?: string | null;
  likesCount?: number;
  commentsCount?: number;
  viewerLiked?: boolean;
}
export interface Forecast { titleId: string; choice: 'hit' | 'flop'; confidence: number; reason: string; createdAt: string; updatedAt: string }
export interface Pulse {
  count: number;
  hit: number;
  flop: number;
  hitShare: number | null;
  interval: [number, number] | null;
  stage: 'no-data' | 'early' | 'growing' | 'established';
  history: {date: string; count: number; hit: number}[];
  myForecast: Forecast | null;
  forecastOpen: boolean;
  target: string;
  humanCount?: number;
  humanHit?: number;
  humanFlop?: number;
  humanHitShare?: number | null;
  aiCount?: number;
  aiHit?: number;
  aiFlop?: number;
  aiHitShare?: number | null;
  crewNotice?: string | null;
}
export type CatalogHealthStatus = 'configured' | 'checking' | 'verified' | 'unavailable';
export interface CatalogHealth {
  status: CatalogHealthStatus;
  checkedAt: string | null;
  message: string;
}
export interface Config { mode: 'demo' | 'tmdb'; region: string; message: string; health: CatalogHealth }
export type CatalogResultScope = 'complete-local' | 'provider-total' | 'loaded-page-titles' | 'mixed-provider-totals';
export type CatalogOrdering = 'demo-source-order' | 'demo-filter-order' | 'provider-page-order' | 'mixed-source-page-order' | 'provider-release-date-ascending' | 'popular-in-window-by-date';
export interface CatalogResponse {
  items: Title[]; page: number; totalPages: number; totalResults: number; mode: 'demo' | 'tmdb';
  /** Qualifies what totalResults counts; old clients may ignore these additive fields. */
  totalResultsScope?: CatalogResultScope;
  totalResultsComplete?: boolean;
  /** Results from two providers/pages are not presented as one globally ranked list. */
  ordering?: CatalogOrdering;
  /** Search uses TMDB's complete matching-result count, independent of collection. */
  searchSemantics?: 'all-matching-titles';
  /** Upcoming is a paginated loaded release list, not an exhaustive calendar. */
  completeness?: 'complete-local' | 'provider-paginated' | 'loaded-page-titles' | 'mixed-provider-pages';
}

// ─── AI Prediction Engine Types ───────────────────────────────────────────────

export type PredictionConfidence = 'very-low' | 'low' | 'medium' | 'high';
export type PredictionFactorImpact = 'positive' | 'neutral' | 'negative';

export interface PredictionFactor {
  label: string;
  impact: PredictionFactorImpact;
  detail?: string;
}

export interface Prediction {
  /** Median revenue estimate in USD, or null if insufficient data. */
  revenueEstimate: number | null;
  /** [low, high] 80% confidence band in USD. */
  revenueRange: [number, number] | null;
  p10RevenueUsd?: number | null;
  p50RevenueUsd?: number | null;
  p90RevenueUsd?: number | null;
  /** 0–100 probability the film is a theatrical hit. */
  hitProbability: number;
  /** 0–100 probability the film underperforms. */
  flopProbability: number;
  brierScoreExpected?: number;
  confidence: PredictionConfidence;
  /** Ordered list of signal factors driving the prediction. */
  factors: PredictionFactor[];
  explanation?: {
    baseUsd: number;
    finalP50Usd: number;
    waterfall: Array<{
      name: string;
      deltaUsd: number;
      cumulativeUsd: number;
      impact: 'positive' | 'negative' | 'neutral';
      explanation: string;
      featureName?: string;
      coefficient?: number;
      value?: number;
      mean?: number;
      contribution?: number;
      label?: string;
    }>;
    topDrivers: string[];
    intercept?: number;
    sumContributions?: number;
    predictedLogRevenue?: number;
  };
  features?: Record<string, { value: any; source: string; confidence: number }>;
  status?: 'ok' | 'insufficient-evidence';
  missingInputs?: string[];
  /** What kind of call this is: a box-office call, a buzz outlook (series / streaming), or none. */
  kind?: 'box-office' | 'buzz' | 'abstain';
  /** 2-4 short "why" lines, strongest first. */
  drivers?: PredictionFactor[];
  /** Worldwide gross range in the region's currency (P10 / P50 / P90). */
  range?: { currency: 'INR' | 'USD'; low: number; mid: number; high: number; fxRate: number; scope: 'worldwide' } | null;
  /** Non-monetary hype outlook for series and streaming premieres. */
  buzz?: { level: 'rising' | 'steady' | 'quiet'; score: number; drivers: PredictionFactor[] } | null;
  /** Why no call was made (kind 'abstain' or 'buzz'). */
  reason?: string | null;
  signalsUsed?: string[];
  /** Data providers that fed this call (tmdb, youtube, trakt, gnews, omdb, catalog). */
  sources?: string[];
  /** True when served from the call frozen on release day. */
  locked?: boolean;
  /** Which hit-probability calibration produced this call (lib/prediction/heuristic.ts). */
  calibration?: string;
  /** The budget the hit line is measured against (2.5x), reported or estimated by the model. */
  budget?: { usd: number; estimated: boolean } | null;
  modelVersion: 'heuristic-v1' | 'cinepulse-ml-v3' | 'cinepulse-heuristic-v2';
  disclaimer: string;
  /** ISO timestamp when this prediction was computed. */
  computedAt: string;
}

// ─── Watch Providers ──────────────────────────────────────────────────────────
export interface WatchProvider {
  providerId: number;
  providerName: string;
  logoPath: string;
}
export interface WatchProviderInfo {
  flatrate: WatchProvider[];
  /** Free to stream (no subscription) and free with ads, when TMDB lists them for the region. */
  free?: WatchProvider[];
  ads?: WatchProvider[];
  rent: WatchProvider[];
  buy: WatchProvider[];
  link: string | null;
  region: string;
}

// ─── Person / Actor / Director Profiles ──────────────────────────────────────
export interface PersonCredit {
  id: string;
  title: string;
  character: string;
  job: string;
  poster: string | null;
  releaseDate: string | null;
  mediaType: MediaType;
}
export interface Person {
  id: number;
  name: string;
  biography: string;
  birthday: string | null;
  placeOfBirth: string | null;
  profilePath: string | null;
  knownForDepartment: string;
  credits: PersonCredit[];
}

// ─── Social Layer & Public Profiles Types ────────────────────────────────────

export type VisibilityLevel = 'public' | 'followers_only' | 'private';

export interface PrivacySettings {
  userId: string;
  watchlistVisibility: VisibilityLevel;
  diaryVisibility: VisibilityLevel;
  ratingsVisibility: VisibilityLevel;
  reviewsVisibility: VisibilityLevel;
  predictionsVisibility: VisibilityLevel;
  activityVisibility: VisibilityLevel;
  showInSearch: boolean;
  allowActivityFrom: 'everyone' | 'followers' | 'nobody';
}

export type FollowStatus = 'accepted' | 'pending';

export interface FollowRecord {
  followerId: string;
  followeeId: string;
  status: FollowStatus;
  createdAt: string;
}

export type TargetType = 'title' | 'user' | 'list' | 'review' | 'activity_event' | 'comment';

export type ActivityType =
  | 'watched'
  | 'rated'
  | 'reviewed'
  | 'added_to_watchlist'
  | 'made_call'
  | 'followed'
  | 'created_list';

export type ActivityEventType = ActivityType;

export interface ActivityEvent {
  id: number;
  userId?: string;
  username?: string;
  displayName?: string;
  avatarUrl?: string | null;
  user: {
    id: string;
    username: string;
    displayName: string;
    avatarUrl?: string | null;
    isAi?: boolean;
    /** Demo-crowd sample member (lib/demoCrowd.ts); always shown with a "Demo" label. */
    isDemo?: boolean;
    isSeed?: boolean;
    aiPersonaId?: string | null;
  };
  type: ActivityType;
  targetType: TargetType;
  targetId: string;
  titleName?: string;
  poster?: string | null;
  metadata: Record<string, any>;
  visibility: VisibilityLevel;
  createdAt: string;
  likesCount: number;
  isLiked?: boolean;
  commentsCount?: number;
}

export interface CommentRecord {
  id: number;
  userId: string;
  username?: string;
  displayName?: string;
  avatarUrl?: string | null;
  user?: {
    id: string;
    username: string;
    displayName: string;
    avatarUrl?: string | null;
    isAi?: boolean;
    /** Demo-crowd sample member (lib/demoCrowd.ts); always shown with a "Demo" label. */
    isDemo?: boolean;
    isSeed?: boolean;
    aiPersonaId?: string | null;
  };
  targetType: TargetType;
  targetId: string;
  body: string;
  createdAt: string;
  deletedAt?: string | null;
  isDeleted?: boolean;
  isOwner?: boolean;
  canDelete?: boolean;
  parentId?: number | null;
  likesCount?: number;
  viewerLiked?: boolean;
}

export interface UserList {
  id: string;
  userId: string;
  username?: string;
  name: string;
  title?: string;
  description?: string | null;
  isRanked: boolean;
  visibility: VisibilityLevel;
  titleIds?: string[];
  items?: { titleId: string; titleName?: string; poster?: string | null; notes?: string; order: number }[];
  itemCount?: number;
  createdAt: string;
  updatedAt: string;
  likesCount?: number;
  bookmarksCount?: number;
  isLiked?: boolean;
  hasLiked?: boolean;
  coverPosters?: Array<string | null>;
  /** Set when the caller asked about one title: whether this list holds it. */
  contains?: boolean;
}

export type NotificationType =
  | 'followed_you'
  | 'liked_review'
  | 'liked_list'
  | 'commented'
  | 'replied'
  | 'friend_review'
  | 'follow_request'
  | 'call_resolved'
  | 'mention'
  | 'milestone'
  | 'taste_recommendation'
  | 'release_day'
  | 'now_streaming'
  | 'leaving_soon'
  | 'person_project'
  | 'verified'
  | 'verification_declined';

export interface NotificationRecord {
  id: number;
  userId: string;
  actorId: string;
  actorUsername?: string;
  actorDisplayName?: string;
  actorAvatarUrl?: string | null;
  actor?: {
    id: string;
    username: string;
    displayName: string;
    avatarUrl?: string | null;
    isAi?: boolean;
    /** Demo-crowd sample member (lib/demoCrowd.ts); always shown with a "Demo" label. */
    isDemo?: boolean;
    isSeed?: boolean;
    aiPersonaId?: string | null;
  };
  type: NotificationType;
  targetType?: string | null;
  targetId?: string | null;
  targetTitle?: string | null;
  /** person_project: whose new project this is. */
  person?: { id: number; name: string };
  /** call_resolved: how the member's call turned out. */
  outcome?: { choice: 'hit' | 'flop'; correct: boolean; revenue: number | null };
  /** For review likes / comments / friend reviews: the reviewed title, so the row can open it. */
  targetTitleId?: string | null;
  /** For release-day and now-streaming alerts: the title concerned. */
  title?: { id: string; title: string; poster: string | null };
  /** For now-streaming alerts: the member's service the title landed on, e.g. "Netflix". */
  provider?: string;
  readAt?: string | null;
  createdAt: string;
}

export interface UserStats {
  filmsWatchedThisYear: number;
  totalWatched: number;
  totalFilmsWatched?: number;
  averageRating: number | null;
  averageRatingGiven?: number | null;
  totalReviews?: number;
  brierScore: number | null;
  accuracyRate?: number | null;
  hitRate?: number | null;
  totalPredictions?: number;
  totalCalls?: number;
  followersCount?: number;
  followingCount?: number;
}

export interface PublicProfile {
  id: string;
  username: string;
  displayName: string;
  bio?: string | null;
  avatarUrl?: string | null;
  profileVisibility: VisibilityLevel;
  isVerified: boolean;
  isAi?: boolean;
  /** Demo-crowd sample member (lib/demoCrowd.ts); always shown with a "Demo" label. */
  isDemo?: boolean;
  isSeed?: boolean;
  aiPersonaId?: string | null;
  createdAt: string;
  favoriteFilms?: any[];
  favoriteTitles?: any[];
  /** Profile header banner (TMDB or demo artwork); only sent with full profile access. */
  bannerUrl?: string | null;
  stats: UserStats;
  followerCount?: number;
  followingCount?: number;
  isFollowing?: boolean;
  isPendingFollow?: boolean;
  isFollower?: boolean;
  isBlocked?: boolean;
  isViewerBlocked?: boolean;
  isOwner?: boolean;
  viewerRelation?: {
    isSelf: boolean;
    isFollowing: boolean;
    followStatus?: 'accepted' | 'pending' | null;
    isFollowedBy: boolean;
    isBlocked: boolean;
  };
  privacySettings?: PrivacySettings;
  /** Set when the profile was found by a username the member has since changed: the current one. */
  movedTo?: string;
  /**
   * The owner's "Show prediction summary on my profile" setting. When false, other viewers get no
   * Brier score / hit rate / call counts in `stats`; the owner still gets them (with a note).
   */
  showPredictionSummary?: boolean;
  /** Most-watched genres (up to 3), only sent with full profile access. */
  topGenres?: string[];
  /** Streaming region (IN / US), only sent with full profile access. */
  region?: string | null;
}

export interface TasteMatchResult {
  score: number | null; // 0 to 100 percentage or null
  coWatchedCount: number;
  agreementDescription?: string;
  description?: string;
}

export interface MutualWatchlistResult {
  count?: number;
  mutualCount?: number;
  titles?: any[];
  mutualTitles?: Title[];
  description?: string;
}

// ─── Social Enhancements (v7) ─────────────────────────────────────────────────

export interface TasteTag {
  tag: string;
  score: number;
  label: string; // human-readable e.g. "70s Arthouse Devotee"
  icon: string;  // emoji
}

export interface YearInReview {
  year: number;
  filmsWatched: number;
  reviewsWritten: number;
  listsCreated: number;
  favoriteGenre: string | null;
  favoriteDecade: string | null;
  totalRatings: number;
  averageRating: number | null;
  topFilms: Array<{ titleId: string; title: string; poster: string | null; rating: number | null }>;
  mostActiveMonth: string | null;
}

export interface ListBookmark {
  userId: string;
  listId: string;
  createdAt: string;
}

export interface ExploreItem {
  id: string;
  itemType: 'film' | 'review' | 'list' | 'user';
  itemId: string;
  title: string;
  subtitle?: string | null;
  imageUrl: string | null;
  engagementScore: number;
  trendingScore?: number | null;
  relevanceScore?: number | null;
  reasonShown: string;
  // Extra fields per type
  extra?: Record<string, any>;
}

export interface TrendingFilm {
  titleId: string;
  title: string;
  poster: string | null;
  watchesLast7d: number;
  avgRatingLast7d: number | null;
  velocity: number;
  trendingRank: number;
  genres?: string[];
}

export interface TrendingReview {
  reviewId: string;
  titleId: string;
  titleName: string;
  poster: string | null;
  rating: number | null;
  body: string;
  spoiler: boolean;
  author: { id: string; username: string; displayName: string; avatarUrl: string | null; isDemo?: boolean };
  likesCount: number;
  commentsCount: number;
  createdAt: string;
  velocityScore: number;
  viewerLiked?: boolean;
}

export interface TrendingList {
  listId: string;
  name: string;
  description: string | null;
  isRanked?: boolean;
  owner: { id: string; username: string; displayName: string; avatarUrl: string | null };
  filmCount: number;
  coverPosters: Array<string | null>;
  likesCount: number;
  bookmarksCount: number;
  updatedAt: string;
  viewerBookmarked?: boolean;
}

export interface RisingUser {
  id: string;
  username: string;
  displayName: string;
  name?: string;
  avatarUrl: string | null;
  bio: string | null;
  followerCount: number;
  followerGrowth: number;
  tasteMatch?: number | null;
  isFollowing?: boolean;
  isDemo?: boolean;
}

export interface FollowSuggestion {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  bio: string | null;
  reason: string;
  sharedFilmsCount: number;
  tasteMatch?: number | null;
  mutualFollowers?: number;
}

export interface GroupedNotification {
  type: NotificationType;
  targetType?: string | null;
  targetId?: string | null;
  actors: Array<{ id: string; username: string; displayName: string; avatarUrl: string | null }>;
  count: number;
  label: string; // "5 people liked your review of Blade Runner 2049"
  latestAt: string;
  isRead: boolean;
  targetTitle?: string | null;
}

