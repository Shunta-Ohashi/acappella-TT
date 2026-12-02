import type { CloudConfig } from './cloud/cloudConfig.ts'

export type AppStartupMode = 'public-live' | 'share' | 'local' | 'cloud-invalid' | 'cloud-enabled'

export const resolveAppStartupMode = ({
  isPublicLive = false,
  isShare,
  cloudStatus,
}: {
  isPublicLive?: boolean
  isShare: boolean
  cloudStatus: CloudConfig['status']
}): AppStartupMode => {
  if (isPublicLive) return 'public-live'
  if (isShare) return 'share'
  if (cloudStatus === 'disabled') return 'local'
  if (cloudStatus === 'invalid') return 'cloud-invalid'
  return 'cloud-enabled'
}
