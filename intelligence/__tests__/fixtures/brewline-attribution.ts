import type { CohortCatalog } from '../../singular-analytics.js';

/**
 * Brewline's cohort events (a home espresso machine maker with a companion app). The ids are fictional
 * stand-ins for Singular's opaque hex event ids.
 */
export const BREWLINE_CATALOG: CohortCatalog = {
  events: [
    { key: 'registration', id: 'aa11aa11aa11aa11aa11aa11aa11aa11', label: 'Registered', unit: 'users', sender: 'Singular SDK (unique)' },
    { key: 'brew_started', id: 'bb22bb22bb22bb22bb22bb22bb22bb22', label: 'Brew started', unit: 'events', sender: 'app SDK (every occurrence)' },
    { key: 'recipe_saved', id: 'cc33cc33cc33cc33cc33cc33cc33cc33', label: 'Recipe saved', unit: 'events', sender: 'app SDK (every occurrence)' },
    { key: 'first_order_paid', id: 'dd44dd44dd44dd44dd44dd44dd44dd44', label: 'First bean order paid', unit: 'users', sender: 'backend (once per user)' },
    { key: 'reorder_7d', id: 'ee55ee55ee55ee55ee55ee55ee55ee55', label: 'Reorder within 7 days', unit: 'users', sender: 'backend (once per user)' },
    { key: 'machine_pair_started', id: 'ff66ff66ff66ff66ff66ff66ff66ff66', label: 'Machine pairing started', unit: 'events', sender: 'app SDK (every occurrence)' },
    { key: 'machine_paired', id: '1177117711771177117711771177aa11', label: 'Machine paired', unit: 'events', sender: 'app SDK (every occurrence)' },
    { key: 'reminder_set', id: '2288228822882288228822882288bb22', label: 'Descale reminder set', unit: 'events', sender: 'app SDK (every occurrence)' },
    { key: 'referral_reward_earned', id: '3399339933993399339933993399cc33', label: 'Referral reward earned', unit: 'users', sender: 'backend (once per user)' },
  ],
  retainedUsersId: '44aa44aa44aa44aa44aa44aa44aa44aa',
};

export const REGISTRATION_METRIC = BREWLINE_CATALOG.events[0].id;
export const RETAINED_USERS_ID = BREWLINE_CATALOG.retainedUsersId!;
