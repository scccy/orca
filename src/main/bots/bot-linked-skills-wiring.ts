import type { Bot } from '../../shared/bot-types'
import type { Repo } from '../../shared/repository/repo-types'
import { linkedSkillsSection, NO_LINKED_SKILLS } from '../native-chat/native-chat-skill-roots'
import {
  botLinkedSkillsFolder,
  linkedSkillListing,
  linkedSkillProjects
} from './bot-skill-projects'
import {
  getBotProjectDisabledSkills,
  mergeBotEffectiveSkillRepoIds,
  type BotProjectRuntimeEnvStore
} from './bot-project-runtime-env'

export function createWiredBotLinkedSkills(deps: {
  store: () => { getRepos: () => readonly Repo[] } & BotProjectRuntimeEnvStore
  botById: (botId: string) => Bot | undefined
  liveSkills: Set<string>
  launchScans: Map<string, { ids: readonly string[] | null; disabled?: ReadonlySet<string> }>
}) {
  const syncLinkedSkills = async (bot: Bot) => {
    const store = deps.store()
    const ids = mergeBotEffectiveSkillRepoIds(bot, store)
    const disabled = getBotProjectDisabledSkills(bot, store)
    const linked = await linkedSkillProjects(
      { ...bot, skillProjects: ids },
      store.getRepos(),
      botLinkedSkillsFolder(bot.id),
      disabled
    )
    return { linked, ids, disabled }
  }

  return {
    syncLinkedSkills,
    turnLinkedSkills: {
      projects: (botId: string) => {
        const bot = deps.botById(botId)
        const ids = bot ? mergeBotEffectiveSkillRepoIds(bot, deps.store()) : []
        return ids.length > 0 ? ids : null
      },
      launchScanned: (sessionId: string) => deps.launchScans.get(sessionId)?.ids ?? null,
      disabledSkills: (id: string) => {
        const bot = deps.botById(id)
        return bot ? getBotProjectDisabledSkills(bot, deps.store()) : undefined
      },
      launchDisabledSkills: (sessionId: string) => deps.launchScans.get(sessionId)?.disabled,
      listed: async (botId: string, projects: readonly string[], sessionId: string) => {
        const store = deps.store()
        const repos = store.getRepos()
        const bot = deps.botById(botId)
        const disabled = bot ? getBotProjectDisabledSkills(bot, store) : undefined
        if (!deps.liveSkills.has(sessionId)) {
          const linked = await linkedSkillListing(projects, repos, disabled)
          return linkedSkillsSection(linked, linked)
        }
        const linked = await linkedSkillProjects(
          { skillProjects: [...projects] },
          repos,
          botLinkedSkillsFolder(botId),
          disabled
        )
        return linkedSkillsSection(linked.projects, [], true)
      }
    },
    resolveBotLinkedSkills: async (bot: Bot, sessionId: string, isLiveProvider: boolean) => {
      try {
        const { linked, ids, disabled } = await syncLinkedSkills(bot)
        deps.launchScans.set(sessionId, { ids: ids.length > 0 ? ids : null, disabled })
        if (isLiveProvider) {
          deps.liveSkills.add(sessionId)
        } else {
          deps.liveSkills.delete(sessionId)
        }
        return linked
      } catch (error) {
        console.warn('[bots] linked project skills could not be prepared', bot.id, error)
        deps.launchScans.delete(sessionId)
        deps.liveSkills.delete(sessionId)
        return NO_LINKED_SKILLS
      }
    }
  }
}
