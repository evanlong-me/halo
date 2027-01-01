import { signal, Text, View } from "nsh";
import { L } from "../../../i18n";
import { layersIcon } from "../../icons";
import { liveSyncStatus } from "../../../agent/memory/live-sync";
import {
  getEnabledSkills,
  getSkillsList,
  openHaloSkillsFolder,
  refreshSkills,
  setSkillsMasterEnabled,
  skillsLoading,
  toggleSkillEnabled,
} from "../../../agent/tools/skills";
import { playSfx } from "../../../agent/voice/sfx";
import { settings } from "../../../llm/providers";
import {
  PillToggle,
  settingsCardStyle,
  SettingsGroupHeader,
  UIButton,
} from "../../primitives";
import { TEXT_BASE, theme } from "../../theme";

export function SkillsListCard() {
  const showAllSkills = signal(false);
  const skills = () => getSkillsList();
  const visibleSkills = () => (showAllSkills() ? skills() : skills().slice(0, 6));

  return (
    <View>
      <SettingsGroupHeader
        title={L("技能", "Skills")}
        icon={layersIcon}
        right={`${getEnabledSkills().length}/${skills().length}`}
        dotColor={settings().skillsEnabled && liveSyncStatus().active ? theme().emerald : undefined}
      />
      <View style={settingsCardStyle()}>
        <View
          style={{
            minHeight: 44,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingHorizontal: 14,
            gap: 12,
            borderBottomWidth: 1,
            borderColor: theme().dividerSoft,
          }}
        >
          <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>
            {L("启用技能", "Enable Skills")}
          </Text>
          <PillToggle
            enabled={() => settings().skillsEnabled}
            onPress={() => {
              setSkillsMasterEnabled(!settings().skillsEnabled);
              playSfx("confirm");
            }}
          />
        </View>

        <View style={{ paddingHorizontal: 14, paddingVertical: 10, gap: 8 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <UIButton
              label={skillsLoading() ? L("扫描中…", "Scanning…") : L("重新扫描", "Rescan")}
              variant="secondary"
              size="md"
              onPress={() => {
                playSfx("confirm");
                void refreshSkills();
              }}
            />
            <UIButton
              label={L("打开目录", "Open Folder")}
              variant="secondary"
              size="md"
              onPress={() => void openHaloSkillsFolder()}
            />
          </View>

          <If when={visibleSkills().length > 0}>
            <View style={{ borderTopWidth: 0.5, borderColor: theme().dividerSoft }}>
              <Each of={visibleSkills()} key={(skill) => skill.id}>
                {(skill) => (
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                      paddingVertical: 8,
                      borderBottomWidth: 0.5,
                      borderColor: theme().dividerSoft,
                    }}
                  >
                    <View style={{ flex: 1, gap: 2 }}>
                      <Text
                        style={{
                          ...TEXT_BASE,
                          fontSize: 11.5,
                          fontWeight: "500",
                          color: skill().enabled ? theme().textPrimary : theme().textMuted,
                          numberOfLines: 1,
                        }}
                      >
                        {skill().name}
                      </Text>
                      <If when={Boolean(skill().description)}>
                        <Text
                          style={{
                            ...TEXT_BASE,
                            fontSize: 10.5,
                            color: theme().textMuted,
                            numberOfLines: 1,
                          }}
                        >
                          {skill().description}
                        </Text>
                      </If>
                    </View>
                    <PillToggle
                      size="sm"
                      enabled={() => skill().enabled}
                      onLabel={L("开", "On")}
                      offLabel={L("关", "Off")}
                      onPress={() => {
                        toggleSkillEnabled(skill().id);
                        playSfx("confirm");
                      }}
                    />
                  </View>
                )}
              </Each>
            </View>
          </If>

          <If when={skills().length > 6}>
            <UIButton
              label={
                showAllSkills()
                  ? L("收起", "Collapse")
                  : L(`查看全部 (${skills().length})`, `Show all (${skills().length})`)
              }
              variant="secondary"
              size="md"
              alignSelf="flex-start"
              onPress={() => showAllSkills.set(!showAllSkills())}
            />
          </If>
        </View>
      </View>
    </View>
  );
}
