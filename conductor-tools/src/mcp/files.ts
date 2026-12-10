import { Config } from './config.js'

export function resolveLocalPath(config: Config): string {
  const proj = config.projects?.[config.projectId]
  const localPath = proj?.localPath ?? config.localPath
  if (!localPath) {
    throw new Error('Run conductor init to set up local project directory')
  }
  return localPath
}
