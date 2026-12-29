import { Button } from "@zonecode/ui/button"
import { useDialog } from "@zonecode/ui/context/dialog"
import { Icon } from "@zonecode/ui/icon"
import { Slash } from "@zonecode/ui/slash"
import { type Component, createMemo, type JSX, Show } from "solid-js"

import { useModels } from "@/providers/models/models"
import { DialogSelectModel } from "@/providers/models/select-dialog"
import { useLanguage } from "@/runtime/i18n/language"
import { useServer } from "@/runtime/server/current"
import { SettingsList } from "@/settings/list"
import { SettingsRow } from "@/settings/row"
import { SettingsServerDataScope } from "@/settings/server-scope"
import { ZoneProvider } from "@/workspaces/zone"
import { createAgentModelSelection, createAgentModelsController, parseAgentModelRef } from "./agent-models"

import "@/settings/settings.css"

function RoleModelRow(rowProps: {
  directory?: string
  zone?: string
  agentID: string
  agentModels: ReturnType<typeof createAgentModelsController>
  title: string
  description: string
  clampDescription?: boolean
  defaultLabel: string
  action: string
  selectLabel: string
  resetLabel: string
}) {
  const dialog = useDialog()
  const language = useLanguage()
  const models = useModels()
  const server = useServer()
  const controller = rowProps.agentModels.createAgent(rowProps.agentID)
  const selection = createAgentModelSelection(models, controller)
  const parsed = createMemo(() => parseAgentModelRef(controller.current()))

  const selected = createMemo(() => {
    const ref = parsed()

    return ref ? models.find({ providerID: ref.providerID, modelID: ref.modelID }) : undefined
  })

  const label = createMemo(() => {
    const raw = controller.current()

    if (!raw) return rowProps.defaultLabel
    const item = selected()

    return item ? item.name : raw
  })

  const openPicker = () => {
    void dialog.show(() => (
      <SettingsServerDataScope server={server.conn} directory={rowProps.directory}>
        <ZoneProvider zone={rowProps.zone ?? ""}>
          <DialogSelectModel model={selection} />
        </ZoneProvider>
      </SettingsServerDataScope>
    ))
  }

  return (
    <SettingsRow
      title={rowProps.title}
      description={
        rowProps.clampDescription ? <span class="line-clamp-2">{rowProps.description}</span> : rowProps.description
      }
    >
      <div class="settings-roles-control" data-focus-scope>
        <Show when={controller.current()}>
          <Button
            size="normal"
            variant="ghost-muted"
            aria-label={rowProps.resetLabel}
            onClick={() => controller.select("")}
          >
            {language.t("common.reset")}
          </Button>
        </Show>
        <Button data-action={rowProps.action} size="normal" variant="ghost-muted" onClick={openPicker}>
          <span class="sr-only">{`${rowProps.selectLabel}: `}</span>
          <span class="flex min-w-0 items-center whitespace-nowrap leading-4">
            <Show when={selected()}>
              {(item) => (
                <>
                  <bdi class="min-w-0 shrink-[2] truncate text-v2-text-text-faint">{item().provider.name}</bdi>
                  <Slash />
                  <span class="sr-only">{" / "}</span>
                </>
              )}
            </Show>
            <bdi class="min-w-0 truncate">{label()}</bdi>
          </span>
          <Show when={selected() && parsed()?.variant}>
            {(variant) => <span class="text-v2-text-text-faint capitalize">{variant()}</span>}
          </Show>
          <Icon name="chevron-down" />
        </Button>
      </div>
    </SettingsRow>
  )
}

/** Fallback title generation row shown on Settings → Models while the Model roles experiment is off. */
export const TitleModelPreference: Component<{ directory?: string; zone?: string }> = (props) => {
  const language = useLanguage()
  const agentModels = createAgentModelsController()

  return (
    <section class="settings-section settings-models-preferences">
      <SettingsList>
        <RoleModelRow
          directory={props.directory}
          agentID="title"
          agentModels={agentModels}
          title={language.t("settings.models.titleModel.title")}
          description={language.t("settings.models.titleModel.description")}
          defaultLabel={language.t("settings.models.titleModel.automatic")}
          action="settings-title-model"
          selectLabel={language.t("settings.models.titleModel.title")}
          resetLabel={language.t("settings.models.titleModel.resetLabel")}
        />
      </SettingsList>
    </section>
  )
}

export const SettingsRoles: Component<{
  directory?: string
  headerAction?: JSX.Element
}> = (props) => {
  const language = useLanguage()
  const agentModels = createAgentModelsController()

  return (
    <>
      <div class="settings-tab-header">
        <div class="settings-tab-header-row">
          <div class="flex min-w-0 flex-col gap-1">
            <h2 class="settings-tab-title">{language.t("settings.roles.title")}</h2>
            <span class="text-11-regular text-v2-text-text-muted">{language.t("settings.roles.description")}</span>
          </div>
          <div class="settings-tab-header-actions">{props.headerAction}</div>
        </div>
      </div>

      <div class="settings-tab-body settings-tab-body--sectioned settings-roles">
        <section class="settings-section">
          <h3 class="settings-section-title">{language.t("settings.roles.section.background")}</h3>
          <SettingsList>
            <RoleModelRow
              directory={props.directory}
              agentID="title"
              agentModels={agentModels}
              title={language.t("settings.models.titleModel.title")}
              description={language.t("settings.models.titleModel.description")}
              defaultLabel={language.t("settings.models.titleModel.automatic")}
              action="settings-title-model"
              selectLabel={language.t("settings.models.titleModel.title")}
              resetLabel={language.t("settings.models.titleModel.resetLabel")}
            />
          </SettingsList>
        </section>
      </div>
    </>
  )
}
