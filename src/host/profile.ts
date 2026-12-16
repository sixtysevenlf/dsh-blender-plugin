/**
 * Host-side profile resolution.
 *
 * DSH_BLENDER_HOME stays the highest-priority explicit home. Otherwise the
 * host profile identity (from profileContext or the injected env) selects a
 * profile-private home, while the shared runtime root stays independent.
 */
import os from 'node:os'
import path from 'node:path'
import { encodeProfileDir, resolveProfileHome, resolveSharedHome } from '../features/dnn/home.js'

export interface HostProfileContext {
  name?: string
  dir?: string
}

export interface HostProfileResolution {
  profile: string | null
  home: string
  sharedRoot: string
  source: 'env' | 'profile' | 'dsh_home' | 'default'
  requestedFrom: string
  profileMode: boolean
  legacy: boolean
}

function clean(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

export function resolveHostProfile(
  options: {
    profileContext?: HostProfileContext | null
    env?: NodeJS.ProcessEnv
    homedir?: string
  } = {},
): HostProfileResolution {
  const env = options.env || process.env
  const homedir = options.homedir || os.homedir()
  const sharedRoot = resolveSharedHome(env, homedir).root
  const contextProfile = clean(options.profileContext?.name)

  const explicit = clean(env.DSH_BLENDER_HOME)
  if (explicit) {
    return {
      profile: null,
      home: path.resolve(explicit),
      sharedRoot,
      source: 'env',
      requestedFrom: 'DSH_BLENDER_HOME=' + explicit,
      profileMode: false,
      legacy: false,
    }
  }

  const envProfileHome = clean(env.DSH_BLENDER_PROFILE_HOME)
  if (envProfileHome) {
    return {
      profile: clean(env.DSH_BLENDER_PROFILE) || contextProfile || null,
      home: path.resolve(envProfileHome),
      sharedRoot,
      source: 'profile',
      requestedFrom: 'DSH_BLENDER_PROFILE_HOME=' + envProfileHome,
      profileMode: true,
      legacy: false,
    }
  }

  if (contextProfile) {
    return {
      profile: contextProfile,
      home: resolveProfileHome(contextProfile, env, homedir),
      sharedRoot,
      source: 'profile',
      requestedFrom: 'profile:' + contextProfile,
      profileMode: true,
      legacy: false,
    }
  }

  const dshHome = clean(env.DSH_HOME)
  if (dshHome) {
    return {
      profile: null,
      home: path.resolve(dshHome, 'dsh-blender'),
      sharedRoot,
      source: 'dsh_home',
      requestedFrom: 'DSH_HOME=' + dshHome,
      profileMode: false,
      legacy: true,
    }
  }

  return {
    profile: null,
    home: path.join(homedir, '.dsh', 'dsh-blender'),
    sharedRoot,
    source: 'default',
    requestedFrom: '~/.dsh',
    profileMode: false,
    legacy: true,
  }
}

/** Inject the resolved profile/shared roots for the Gateway child process. */
export function applyProfileEnvironment(
  resolution: HostProfileResolution,
  env: NodeJS.ProcessEnv = process.env,
): void {
  env.DSH_BLENDER_SHARED_HOME = resolution.sharedRoot
  if (resolution.profileMode) {
    env.DSH_BLENDER_PROFILE_HOME = resolution.home
    if (resolution.profile) env.DSH_BLENDER_PROFILE = resolution.profile
    delete env.DSH_BLENDER_HOME
  }
}

export { encodeProfileDir }
