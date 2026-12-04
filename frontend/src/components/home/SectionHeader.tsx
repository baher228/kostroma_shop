import { Pressable, StyleSheet, Text, View } from 'react-native';
import { AppIcon } from './AppIcon';
import type { AppIconName } from './AppIcon';
import { homeTheme as t } from './theme';

type HeaderAction = {
  icon: AppIconName;
  label: string;
  onPress: () => void;
  expanded?: boolean;
};

const HeaderButton = ({ icon, label, onPress, expanded }: HeaderAction) => (
  <Pressable
    accessibilityRole="button"
    accessibilityLabel={label}
    accessibilityState={expanded === undefined ? undefined : { expanded }}
    style={styles.button}
    onPress={onPress}
  >
    <AppIcon name={icon} size={24} color={t.text} />
  </Pressable>
);

export const SectionHeader = ({
  title, fontScale, onBack, action,
}: {
  title: string;
  fontScale: number;
  onBack?: () => void;
  action?: HeaderAction;
}) => (
  <View style={styles.row}>
    {onBack && <HeaderButton icon="chevronLeft" label="На главную" onPress={onBack} />}
    <Text accessibilityRole="header" style={[styles.title, { fontSize: Math.round(22 * fontScale) }]} numberOfLines={1}>
      {title}
    </Text>
    {action && <HeaderButton {...action} />}
  </View>
);

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2, marginBottom: 8 },
  button: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: t.card,
    borderWidth: 1,
    borderColor: t.border,
  },
  title: { flex: 1, fontWeight: '800', color: t.text },
});
