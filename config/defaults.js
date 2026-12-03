// config/defaults.js: every default an operator might want to change, in one place.
// Loyalty settings here are only the starting values; the admin edits the live ones in the app.

export const APP = {
  dbName: 'cafe-loyalty',
  dbVersion: 2,                 // v1 = the single-object store of the first release
  backupFormat: 'cafe-loyalty-backup',
  backupVersion: 2,
};

// Logo image. Put your file in assets/ (e.g. assets/logo.png) and set its path here.
// Empty = the built-in "OR coffee" wordmark.
export const BRAND = { logo: '' };

export const LOYALTY_DEFAULTS = {
  cafe_name: 'Our Cafe',
  country_code: '91',
  points_per_visit: 10,
  visit_cooldown_hours: 4,      // one counted visit per customer per N hours
  reward_threshold: 100,
  reward_name: 'Free coffee',
  points_expiry_days: 0,        // 0 = never
  reminder_visits_away: 2,
  reminder_template: 'Hi {{customer_name}}! You are only {{visits_away}} visits away from your next {{reward_name}} at {{cafe_name}} ☕',
  reminder_min_days: 7,
  instagram_url: '',
  current_offer: '',
  wifi_ssid: '',
  wifi_password: '',
  signup_token: '',             // printed in table QRs; rotate it to retire old printed codes
};

export const DEFAULT_BADGES = [
  { name: 'First Sip', icon: '☕', description: 'Your first visit', type: 'visits', value: 1 },
  { name: 'Regular', icon: '⭐', description: '10 visits', type: 'visits', value: 10 },
];

export const SYNC = {
  pollSeconds: 20,
  requestTimeoutMs: 15000,
  startupTimeoutMs: 12000,
  pageSize: 500,
  pushBatch: 200,
  overlapMs: 2000,              // re-read the last 2s each cycle: rows committed late still arrive
  writeDebounceMs: 1200,
};

export const CARD_REFRESH_SECONDS = 30;
export const BACKUP_REMINDER_DAYS = 7;
export const LOCAL_PIN_ATTEMPTS = 5;
