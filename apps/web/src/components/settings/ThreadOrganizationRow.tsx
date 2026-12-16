import { orchestrationEnvironment } from "../../state/orchestration";
import { type EnvironmentQueryView, useEnvironmentQuery } from "../../state/query";
import {
  MAX_THREAD_ORGANIZATION_PHRASE_LENGTH,
  MAX_THREAD_ORGANIZATION_PHRASES,
  MAX_THREAD_ORGANIZATION_RULES,
  type EnvironmentId,
  type ThreadOrganizationRule,
  type ThreadGroup,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { useProjects } from "../../state/entities";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { threadRuleEditIndex } from "./scopedSettings";
import { SettingsRow, useSettingsControlLock } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

const ruleSettings = { serverScoped: true, settingKeys: ["threadOrganizationRules"] } as const;

export function ThreadOrganizationRow() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const { scope, environments, environment } = useSettingsScope();
  const settings = useScopedSettings();
  const lock = useSettingsControlLock(ruleSettings);
  if (scope.kind === "project" || scope.kind === "checkout") return null;
  const environmentId = environments.length === 1 ? environments[0]?.environmentId : undefined;
  const reason =
    environmentId === undefined
      ? gt`Select one environment to manage its rules.`
      : environment?.serverConfig?.environment.capabilities.threadOrganizationRules !== true ||
          environment.serverConfig.environment.capabilities.threadOrganizationRulePreconditions !==
            true
        ? gt`Connect to a server that supports automatic thread grouping.`
        : !settings.threadGroupsEnabled
          ? gt`Turn on Thread groups to use rules. Your saved rules stay on this machine.`
          : lock.reason;
  return (
    <SettingsRow
      {...searchableSetting("thread-organization")}
      {...ruleSettings}
      description={
        reason ??
        gt`Match whole phrases in the first message, ignoring case. Settled or snoozed groups still match. Archived or ambiguous groups are skipped. Undo with Remove from group.`
      }
    >
      {environmentId !== undefined ? (
        <RuleEditor
          key={environmentId}
          enabled={!reason}
          environmentId={environmentId}
          rules={settings.threadOrganizationRules}
        />
      ) : null}
    </SettingsRow>
  );
}

function RuleEditor({
  enabled,
  environmentId,
  rules,
}: {
  enabled: boolean;
  environmentId: EnvironmentId;
  rules: readonly ThreadOrganizationRule[];
}) {
  const updateSettings = useUpdateScopedSettings();
  const directory = useEnvironmentQuery(
    enabled ? orchestrationEnvironment.threadGroups({ environmentId, input: {} }) : null,
  );
  const projects = useProjects().filter(
    (project) => project.environmentId === environmentId && !project.archivedAt,
  );
  if (!enabled) return null;
  return (
    <ThreadRuleEditor
      directory={directory}
      projects={projects}
      rules={rules}
      updateSettings={updateSettings}
    />
  );
}

export function ThreadRuleEditor({
  directory,
  projects,
  rules,
  updateSettings,
}: {
  directory: EnvironmentQueryView<readonly ThreadGroup[]>;
  projects: ReturnType<typeof useProjects>;
  rules: readonly ThreadOrganizationRule[];
  updateSettings: ReturnType<typeof useUpdateScopedSettings>;
}) {
  const gt = useGT();
  const [editing, setEditing] = useState<{
    index: number;
    original: ThreadOrganizationRule | undefined;
    groupId: string;
    projectId: string;
    text: string;
  } | null>(null);
  if (directory.error)
    return (
      <Button variant="outline" size="sm" onClick={directory.refresh}>
        <T>Retry</T>
      </Button>
    );
  if (!directory.data) return <T>Loading…</T>;
  const groups = directory.data;
  const { groupId = "", projectId = "", text = "" } = editing ?? {};
  const editIndex = editing ? threadRuleEditIndex(rules, editing.original, editing.index) : -1;
  const conflict = editing !== null && editIndex === -1;
  const group = groups.find((item) => item.id === groupId);
  const project = projects.find((item) => item.id === projectId);
  const phrases = [
    ...new Set(
      text
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean),
    ),
  ];
  const tooLong =
    phrases.length > MAX_THREAD_ORGANIZATION_PHRASES ||
    phrases.some((phrase) => phrase.length > MAX_THREAD_ORGANIZATION_PHRASE_LENGTH);
  const canSave =
    !directory.isPending &&
    group &&
    (!projectId || project) &&
    phrases.length > 0 &&
    !tooLong &&
    ((editIndex >= 0 && editIndex < rules.length) || rules.length < MAX_THREAD_ORGANIZATION_RULES);
  const save = () => {
    if (!canSave || !group || editing === null) return;
    const next = [...rules];
    next[conflict ? rules.length : editIndex] = {
      groupId: group.id,
      phrases,
      ...(project ? { projectId: project.id } : {}),
    };
    setEditing(null);
    updateSettings(
      { threadOrganizationRules: next },
      {
        onFailed: () => {
          directory.refresh();
          setEditing((current) => current ?? editing);
        },
      },
    );
  };
  const edit = (index: number) => {
    directory.refresh();
    const rule = rules[index];
    setEditing({
      index,
      original: rule,
      groupId: rule?.groupId ?? "",
      projectId: rule?.projectId ?? "",
      text: rule?.phrases.join("\n") ?? "",
    });
  };
  const allProjects = gt`All projects`;
  const projectName = (id: string) => {
    const target = projects.find((item) => item.id === id);
    if (!target) return gt`Unavailable project (${{ id }})`;
    return projects.some((item) => item.id !== id && item.title === target.title)
      ? `${target.title} (${target.workspaceRoot})`
      : target.title;
  };
  const groupName = (id: string) => {
    const name = groups.find((item) => item.id === id)?.name;
    if (!name) return gt`Unavailable group (${{ id }})`;
    return groups.some((item) => item.id !== id && item.name === name) ? `${name} (${id})` : name;
  };
  const occurrences = new Map<string, number>();
  const rowKeys = rules.map((rule) => {
    const key = JSON.stringify([rule.groupId, rule.projectId, rule.phrases]);
    const occurrence = occurrences.get(key) ?? 0;
    occurrences.set(key, occurrence + 1);
    return `${key}:${occurrence}`;
  });
  return (
    <div className="my-3 grid gap-3">
      <div>
        <Button
          variant="outline"
          size="sm"
          disabled={directory.isPending}
          onClick={directory.refresh}
        >
          <T>Refresh</T>
        </Button>
      </div>
      {rules.map((rule, index) => (
        <div
          key={rowKeys[index]}
          role="group"
          aria-label={[
            groupName(rule.groupId),
            rule.projectId ? projectName(rule.projectId) : allProjects,
            ...rule.phrases,
          ].join(", ")}
          className="flex items-center gap-2"
        >
          <div className="min-w-0 flex-1 text-sm wrap-anywhere">
            {groupName(rule.groupId)} · {rule.projectId ? projectName(rule.projectId) : allProjects}
            <div className="text-xs text-muted-foreground">{rule.phrases.join(" · ")}</div>
          </div>
          <Button size="sm" variant="ghost" disabled={editing !== null} onClick={() => edit(index)}>
            <T>Edit</T>
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={index === editIndex}
            onClick={() =>
              updateSettings({ threadOrganizationRules: rules.filter((_, i) => i !== index) })
            }
          >
            <T>Remove</T>
          </Button>
        </div>
      ))}
      {groups.length === 0 && editing === null ? (
        <p className="text-xs text-muted-foreground">
          <T>Create a group from a thread menu or reopen a grouped thread on this machine.</T>
        </p>
      ) : editing === null ? (
        <div>
          <Button
            size="sm"
            variant="outline"
            disabled={rules.length >= MAX_THREAD_ORGANIZATION_RULES}
            onClick={() => edit(rules.length)}
          >
            <T>Add rule</T>
          </Button>
        </div>
      ) : (
        <div className="grid gap-2">
          <div className="grid gap-2 @min-[32rem]/settings-row:grid-cols-2">
            <Select
              value={groupId}
              onValueChange={(id) => setEditing({ ...editing, groupId: id ?? "" })}
            >
              <SelectTrigger aria-label={gt`Destination group`}>
                <SelectValue>{groupId ? groupName(groupId) : gt`Choose a group`}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {groups.map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    {groupName(item.id)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            <Select
              value={projectId}
              onValueChange={(id) => setEditing({ ...editing, projectId: id ?? "" })}
            >
              <SelectTrigger aria-label={gt`Match project`}>
                <SelectValue>{projectId ? projectName(projectId) : allProjects}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="">{allProjects}</SelectItem>
                {projects.map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    {projectName(item.id)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
          <label className="grid gap-1 text-xs text-muted-foreground">
            <T>Match any phrase, one per line</T>
            <Textarea
              rows={3}
              value={text}
              onChange={(event) => setEditing({ ...editing, text: event.target.value })}
            />
          </label>
          {conflict ? (
            <p role="alert" className="text-xs text-error-foreground">
              <T>
                The original rule changed or was removed. You can save your edits as a new rule.
              </T>
            </p>
          ) : null}
          {tooLong ? (
            <p role="alert" className="text-xs text-error-foreground">
              {gt`Use up to ${{ count: MAX_THREAD_ORGANIZATION_PHRASES }} phrases of ${{ length: MAX_THREAD_ORGANIZATION_PHRASE_LENGTH }} characters each.`}
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setEditing(null)}>
              <T>Cancel</T>
            </Button>
            <Button size="sm" disabled={!canSave} onClick={save}>
              {conflict ? <T>Save as new rule</T> : <T>Save rule</T>}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
