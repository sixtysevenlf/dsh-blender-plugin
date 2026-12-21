/**
 * Settings slice assembly: one factory binds React/data into the module-level
 * component closures and returns the config surfaces registered by the web entry.
 */
import type { ReactLike } from '../context.js'
import type { DataApi } from '../data.js'
import {
  BlenderPluginConfigSummary,
  ConfigButton,
  ConfigModalShell,
  ConfigNotice,
  bindShell,
} from './shell.js'
import { bindConfig } from './config.js'
import { bindConfigBody } from './config-body.js'
import { BlenderPluginConfigPage, BlenderPluginConfigPanel, bindConfigPage } from './config-page.js'
import { bindDnnCore } from './dnn-core.js'
import { DnnConfigSection, bindDnn } from './dnn.js'
import { bindDnnFields } from './dnn-fields.js'
import { bindDnnModals } from './dnn-modals.js'
import { PortConfigSection, bindPortConfig } from './port.js'

export interface SettingsDeps {
  React: ReactLike
  data: DataApi
  /** Reserved host override for the virtual-gui RPC channel; unused today. */
  virtualGuiRpc?: unknown
}

export interface SettingsApi {
  ConfigButton: typeof ConfigButton
  ConfigNotice: typeof ConfigNotice
  BlenderPluginConfigSummary: typeof BlenderPluginConfigSummary
  ConfigModalShell: typeof ConfigModalShell
  BlenderPluginConfigPage: typeof BlenderPluginConfigPage
  BlenderPluginConfigPanel: typeof BlenderPluginConfigPanel
  DnnConfigSection: typeof DnnConfigSection
  PortConfigSection: typeof PortConfigSection
}

export function createSettings(deps: SettingsDeps): SettingsApi {
  bindShell(deps.React)
  bindConfig(deps.React, deps.data)
  bindConfigBody(deps.React, deps.data)
  bindDnnCore(deps.React, deps.data)
  bindDnnFields(deps.React)
  bindDnn(deps.React, deps.data)
  bindDnnModals(deps.React)
  bindPortConfig(deps.React, deps.data)
  bindConfigPage(deps.React)
  return {
    ConfigButton: ConfigButton,
    ConfigNotice: ConfigNotice,
    BlenderPluginConfigSummary: BlenderPluginConfigSummary,
    ConfigModalShell: ConfigModalShell,
    BlenderPluginConfigPage: BlenderPluginConfigPage,
    BlenderPluginConfigPanel: BlenderPluginConfigPanel,
    DnnConfigSection: DnnConfigSection,
    PortConfigSection: PortConfigSection,
  }
}
