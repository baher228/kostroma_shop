import { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { acceptsDecimalDraft, decimalDraft, editQuantityDraft } from '../../../shared/decimal-input';

type Props = {
  value: string;
  maximum: number;
  disabled: boolean;
  onChange: (value: string) => void;
  onNext: () => void;
};

const keys = [
  ['1', '2', '3'],
  ['4', '5', '6'],
  ['7', '8', '9'],
  [',', '0', 'Backspace'],
];

export function InventoryQuantityInput({ value, maximum, disabled, onChange, onNext }: Props) {
  const [selection, setSelection] = useState({ start: value.length, end: value.length });
  const wholeDigits = String(maximum).length;

  const press = (key: string) => {
    const edit = editQuantityDraft(value, selection, key, wholeDigits);
    if (!edit) return;
    setSelection(edit.selection);
    onChange(edit.value);
  };

  return (
    <View style={styles.container}>
      <TextInput
        accessibilityLabel="Количество"
        style={styles.input}
        value={value}
        selection={selection}
        onSelectionChange={event => setSelection(event.nativeEvent.selection)}
        onChangeText={text => {
          if (acceptsDecimalDraft(text, wholeDigits)) onChange(decimalDraft(text));
        }}
        placeholder={`0–${maximum}`}
        editable={!disabled}
        autoFocus
        autoCorrect={false}
        showSoftInputOnFocus={false}
        returnKeyType="next"
        submitBehavior="submit"
        onSubmitEditing={onNext}
      />
      {keys.map(row => (
        <View key={row[0]} style={styles.row}>
          {row.map(key => (
            <Pressable
              key={key}
              accessibilityRole="button"
              accessibilityLabel={key === ',' ? 'Ввести запятую' : key === 'Backspace' ? 'Удалить символ' : key}
              disabled={disabled}
              onPress={() => press(key)}
              style={({ pressed }) => [styles.key, key === ',' && styles.comma, pressed && styles.pressed]}
            >
              <Text style={styles.label}>{key === 'Backspace' ? '⌫' : key}</Text>
            </Pressable>
          ))}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: 8 },
  input: {
    backgroundColor: '#fff', color: '#1f2f26', borderWidth: 1, borderColor: '#c6d3c8',
    borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8, fontSize: 34, fontWeight: '600',
  },
  row: { flexDirection: 'row', gap: 8 },
  key: {
    flex: 1, minHeight: 76, borderRadius: 12, backgroundColor: '#e1ebe4',
    alignItems: 'center', justifyContent: 'center',
  },
  comma: { backgroundColor: '#badfc8' },
  pressed: { backgroundColor: '#93bea4' },
  label: { color: '#1f2f26', fontSize: 36, fontWeight: '700' },
});
