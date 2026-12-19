import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const ROOT_DIR = path.resolve(__dirname, '../../../..');
export const NATIVE_DIR = path.join(ROOT_DIR, 'native');
export const CARD_SCRIPTS_DIR = path.join(ROOT_DIR, 'CardScripts');
export const BABEL_CDB_DIR = path.join(ROOT_DIR, 'BabelCDB');
export const CDB_ESP_DIR = path.join(ROOT_DIR, 'CDBEsp');
export const LFLISTS_DIR = path.join(ROOT_DIR, 'LFLists');
export const DECKS_DIR = path.join(ROOT_DIR, 'decks');
export const STARTER_DECKS_DIR = path.join(DECKS_DIR, 'StarterDecks');
export const SOUNDS_DIR = path.join(ROOT_DIR, 'Sounds');
export const IMAGES_DIR = path.join(ROOT_DIR, 'Images');
export const DATA_DIR = path.join(ROOT_DIR, 'data');
export const MD_RARITIES_PATH = path.join(DATA_DIR, 'master_duel_rarities.json');
export const LOGS_DIR = path.join(DATA_DIR, 'logs');
export const ERROR_LOG_PATH = path.join(LOGS_DIR, 'errors.log');
export const CARD_CACHE_DIR = path.join(DATA_DIR, 'card-cache');
export const CARD_IMAGES_DIR = path.join(CARD_CACHE_DIR, 'images');
export const CARD_META_DIR = path.join(CARD_CACHE_DIR, 'meta');
export const PLATFORM_DB_PATH = path.join(DATA_DIR, 'platform.sqlite');
export const CLIENT_DIST_DIR = path.join(ROOT_DIR, 'packages', 'client', 'dist');
