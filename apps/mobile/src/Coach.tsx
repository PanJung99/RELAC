import { useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { coachSummary, issueStyles } from '@relac/client';
import type { Message } from '@relac/contracts';

export function Coach({ messages, disabled }: { messages: Message[]; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const { bottom } = useSafeAreaInsets();
  const { suggestions, count, pending, status } = coachSummary(messages);
  const close = () => setOpen(false);
  return <>
    <Pressable accessibilityRole="button" disabled={disabled} onPress={() => setOpen(true)}
      style={[s.toggle, disabled && { opacity: 0.5 }]}>
      <Text style={s.link}>口语教练{count ? ` · ${count}` : pending ? '…' : ''}</Text>
    </Pressable>
    <Modal visible={open} transparent animationType="slide" onRequestClose={close}>
      <View style={s.overlay}>
        <Pressable style={StyleSheet.absoluteFill} accessibilityLabel="收起口语建议" onPress={close} />
        <View style={[s.sheet, { paddingBottom: bottom + 12 }]}>
          <View style={s.heading}>
            <Text style={s.title}>口语建议</Text>
            <Pressable accessibilityRole="button" hitSlop={10} onPress={close}><Text style={s.link}>收起</Text></Pressable>
          </View>
          <ScrollView>
            {status ? <Text style={[s.note, s.section]}>{status}</Text> : null}
            {suggestions.map(row => <View style={s.section} key={row.id}>
              <Text style={s.note}>你的原句</Text>
              <Text selectable style={s.text}>{row.content}</Text>
              {row.assessment!.issues.map(issue => <View key={issue.id} style={s.issue}>
                <Text style={{ fontWeight: '600', color: issueStyles[issue.type].color }}>
                  {issueStyles[issue.type].title} · {issue.label}
                </Text>
                <Text selectable style={s.text}><Text style={s.original}>{issue.original}</Text> → <Text style={s.link}>{issue.replacement}</Text></Text>
                <Text selectable style={[s.text, s.example]}>{issue.correctedSentence}</Text>
                <Text selectable style={s.note}>{issue.explanation}</Text>
              </View>)}
            </View>)}
          </ScrollView>
        </View>
      </View>
    </Modal>
  </>;
}

const s = StyleSheet.create({
  toggle: { backgroundColor: '#e7efe4', paddingVertical: 8, paddingHorizontal: 12, borderRadius: 18 },
  link: { color: '#315e4b', fontWeight: '600' },
  overlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: '#172c2544' },
  sheet: { maxHeight: '76%', backgroundColor: '#fffefa', borderTopLeftRadius: 24, borderTopRightRadius: 24 },
  heading: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: 22 },
  title: { fontSize: 20, fontWeight: '600', color: '#243e35' },
  section: { paddingHorizontal: 22, paddingVertical: 16, borderTopColor: '#e6ebdf', borderTopWidth: 1 },
  issue: { marginTop: 16, gap: 7 },
  original: { color: '#88675d', textDecorationLine: 'line-through' },
  example: { backgroundColor: '#edf3e9', borderRadius: 10, padding: 12 },
  note: { color: '#526357', fontSize: 14, lineHeight: 22 },
  text: { color: '#243e35', fontSize: 16, lineHeight: 24 },
});
