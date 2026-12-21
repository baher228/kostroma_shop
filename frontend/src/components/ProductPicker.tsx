import { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

type Props = {
  options: { productId: string; name: string }[];
  value: string;
  onSelect: (id: string) => void;
  destination?: boolean;
};

export function ProductPicker({ options, value, onSelect, destination }: Props) {
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState('');
  const selected = options.find(item => item.productId === value);
  const label = destination ? 'Место в списке' : 'Товар';
  const title = destination
    ? selected ? `Перед «${selected.name}»` : 'В конец списка'
    : selected?.name ?? 'Выберите товар';

  const select = (id: string) => {
    onSelect(id);
    setExpanded(false);
    setQuery('');
  };

  return (
    <View>
      <Pressable style={styles.row} accessibilityRole="button" accessibilityState={{ expanded }}
        onPress={() => setExpanded(!expanded)}>
        <Text style={styles.label}>{label}</Text>
        <Text style={styles.value}>{title} {expanded ? '▴' : '▾'}</Text>
      </Pressable>
      {expanded && (
        <>
          <TextInput placeholder="Поиск по названию" style={styles.row} value={query} onChangeText={setQuery} />
          {destination && <Pressable style={styles.row} onPress={() => select('')}><Text>В конец списка</Text></Pressable>}
          {options.map((item, index) => {
            if (!item.name.toLowerCase().includes(query.trim().toLowerCase())) return null;
            return (
              <Pressable key={item.productId} style={styles.row} onPress={() => select(item.productId)}>
                <Text>{index + 1}. {destination && (index === 0 ? 'В начало списка, перед ' : 'Перед ')}{item.name}</Text>
              </Pressable>
            );
          })}
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { padding: 12, backgroundColor: '#fff', borderBottomWidth: 1, borderColor: '#c6d3c8' },
  label: { color: '#344b3d', fontSize: 14, fontWeight: '700' },
  value: { color: '#1f2f26', fontSize: 17, marginTop: 4 },
});
