import { createClient } from '@supabase/supabase-js'
import type { EnabledCloudConfig } from '../cloud/supabaseClient.ts'
import {
  createSupabaseLiveTimetableRepository,
  type LiveTimetableRepository,
} from './liveTimetableRepository.ts'

export const createPublicLiveTimetableReader = (
  config: EnabledCloudConfig,
): LiveTimetableRepository['loadPublic'] => {
  // An explicit token provider skips Supabase Auth initialization entirely.
  // PostgREST uses the publishable key without consulting browser auth storage.
  const client = createClient(config.supabaseUrl, config.supabasePublishableKey, {
    accessToken: async () => null,
  })
  return createSupabaseLiveTimetableRepository(client).loadPublic
}
