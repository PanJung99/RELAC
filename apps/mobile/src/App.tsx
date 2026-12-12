import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, AppState, FlatList, KeyboardAvoidingView, Linking, Modal, Platform,
  Pressable, ScrollView, StatusBar, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { canHoldToTalk, createApi, difficultyLabels } from '@relac/client';
import { messageRuns } from '@relac/markdown';
import type { Character, Message, Settings } from '@relac/contracts';
import { useServerDiscovery, type DiscoveredServer } from './discovery';
import { NativeAudio } from './native-audio';
import { VoiceSession, type VoicePhase } from './voice-session';
import { getRecordingPermissionsAsync, requestRecordingPermissionsAsync } from 'expo-audio';
import { ChatLifecycle } from './chat-lifecycle';
import { Coach } from './Coach';

const colors = { background: '#f6f7f1', panel: '#ffffff', ink: '#243e35', muted: '#758578',
  green: '#315e4b', pale: '#e5eddf', border: '#dce4d6', error: '#a45640' };
const phaseLabels: Record<VoicePhase, string> = {
  connecting: '正在连接', ready: '可以开始聊天', preparing: '正在打开麦克风', recording: '正在听你说',
  uploading: '正在提交录音', transcribing: '正在识别', thinking: '正在思考',
  synthesizing: '正在准备语音', playing: '正在说话', disconnected: '连接已断开',
};

function Button({ title, onPress, disabled, secondary }: {
  title: string; onPress(): void; disabled?: boolean; secondary?: boolean;
}) {
  return <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress}
    style={({ pressed }) => [s.button, secondary && s.secondary, (disabled || pressed) && s.dim]}>
    <Text style={[s.buttonText, secondary && s.secondaryText]}>{title}</Text>
  </Pressable>;
}

function ServerSearch({ connect }: { connect(server: DiscoveredServer): void }) {
  const { servers, searching, error, retry } = useServerDiscovery(connect);
  return <SafeAreaView style={s.screen}>
    <View style={s.searchBody}>
      <Text style={s.brand}>RELAC</Text>
      <View style={s.orbit}><Text style={s.orbitText}>r.</Text></View>
      <Text style={s.title}>{searching ? '寻找你的聊天空间' : servers.length ? '选择你的电脑' : '还没找到你的电脑'}</Text>
      <Text style={s.description}>在电脑上启动 RELAC，让手机和电脑连接同一个局域网。</Text>
      {searching && <ActivityIndicator color={colors.green} style={s.spinner} />}
      {servers.map(server => <Pressable key={server.instanceId} onPress={() => connect(server)} style={s.card}>
        <Text style={s.cardTitle}>{server.name}　↗</Text>
        <Text style={s.caption}>连接这个聊天空间</Text>
      </Pressable>)}
      {error ? <Text accessibilityRole="alert" style={s.error}>{error}</Text> : null}
      {!searching && !servers.length && !error &&
        <Text style={s.caption}>请检查本地网络权限、电脑防火墙，避免使用访客 Wi-Fi。</Text>}
      {!searching && <Button title="重新搜索" onPress={retry} secondary />}
    </View>
  </SafeAreaView>;
}

function CharacterEditor({ server, saved, close }: {
  server: DiscoveredServer; saved(character: Character): void; close(): void;
}) {
  const [name, setName] = useState('');
  const [prompt, setPrompt] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  async function save() {
    setSaving(true); setError('');
    try {
      const character = await createApi(server.baseURL)<Character>('/characters', 'POST', { name: name.trim(), systemPrompt: prompt.trim() });
      saved(character);
    } catch (error) { setError(error instanceof Error ? error.message : '保存失败'); }
    finally { setSaving(false); }
  }
  return <Modal animationType="slide" onRequestClose={close}>
    <SafeAreaView style={s.screen}>
      <KeyboardAvoidingView style={s.grow} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={s.form} keyboardShouldPersistTaps="handled">
          <Text style={s.title}>认识一位新伙伴</Text>
          <Text style={s.caption}>一个名字，一点性格，就可以开始聊天。</Text>
          <Text style={s.label}>名字</Text>
          <TextInput accessibilityLabel="角色名字" value={name} onChangeText={setName} maxLength={100} style={s.input} placeholder="TA 叫什么？" />
          <Text style={s.label}>角色设定</Text>
          <TextInput accessibilityLabel="角色设定" value={prompt} onChangeText={setPrompt} multiline maxLength={20000}
            style={[s.input, s.prompt]} textAlignVertical="top" placeholder="TA 是谁、有什么性格、会怎样和你聊天……" />
          {error ? <Text style={s.error}>{error}</Text> : null}
          <Button title={saving ? '保存中…' : '创建角色'} onPress={() => void save()} disabled={saving || !name.trim() || !prompt.trim()} />
          <Button title="取消" onPress={close} disabled={saving} secondary />
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  </Modal>;
}

function CharacterList({ server, select, disconnect }: {
  server: DiscoveredServer; select(character: Character): void; disconnect(): void;
}) {
  const [characters, setCharacters] = useState<Character[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    setLoading(true); setError('');
    void createApi(server.baseURL)<Character[]>('/characters', 'GET', undefined, abort.signal)
      .then(rows => { if (!abort.signal.aborted) setCharacters(rows); })
      .catch(error => { if (!abort.signal.aborted) setError(error instanceof Error ? error.message : '加载失败'); })
      .finally(() => { if (!abort.signal.aborted) setLoading(false); });
    return () => abort.abort();
  }, [server.baseURL, revision]);
  return <SafeAreaView style={s.screen}>
    <View style={s.header}><View><Text style={s.brand}>RELAC</Text><Text style={s.caption}>{server.name}</Text></View>
      <Pressable accessibilityRole="button" onPress={disconnect}><Text style={s.link}>切换电脑</Text></Pressable></View>
    <FlatList data={characters} keyExtractor={item => String(item.id)} contentContainerStyle={s.list}
      ListHeaderComponent={<><Text style={s.title}>今天，想和谁聊聊？</Text><Text style={s.description}>一点日常，一段对话。</Text></>}
      renderItem={({ item }) => <Pressable style={s.card} onPress={() => select(item)}>
        <View style={s.row}><View style={s.avatar}><Text style={s.avatarText}>{item.name.slice(0, 1)}</Text></View>
          <View style={s.grow}><Text style={s.cardTitle}>{item.name}</Text><Text style={s.caption}>继续我们的聊天</Text></View>
          <Text style={s.link}>↗</Text></View>
      </Pressable>}
      ListEmptyComponent={loading ? <ActivityIndicator color={colors.green} /> : !error ? <Text style={s.description}>创建你的第一个角色，赋予 TA 一点性格。</Text> : undefined}
      ListFooterComponent={<>{error ? <><Text style={s.error}>{error}</Text><Button title="重新加载" onPress={() => setRevision(value => value + 1)} secondary /></> : null}
        <Button title="＋ 创建角色" onPress={() => setCreating(true)} secondary /></>} />
    {creating && <CharacterEditor server={server} close={() => setCreating(false)} saved={character => {
      setCharacters(current => [...current, character]); setCreating(false); select(character);
    }} />}
  </SafeAreaView>;
}

function Chat({ server, character, back }: {
  server: DiscoveredServer; character: Character; back(): void;
}) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [phase, setPhase] = useState<VoicePhase>('connecting');
  const [error, setError] = useState('');
  const [configured, setConfigured] = useState(false);
  const [retry, setRetry] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const session = useRef<VoiceSession | null>(null);
  const [hold, setHold] = useState(false);
  const [cancel, setCancel] = useState(false);
  const startY = useRef(0);
  const [difficulty, setDifficulty] = useState(character.difficulty);
  const [choosingLevel, setChoosingLevel] = useState(false);
  const [savingLevel, setSavingLevel] = useState(false);

  async function changeDifficulty(value: string) {
    setChoosingLevel(false);
    setSavingLevel(true);
    try {
      const updated = await createApi(server.baseURL)<Character>(`/characters/${character.id}`, 'PATCH', { difficulty: value || null });
      setDifficulty(updated.difficulty);
    } catch (error) {
      setError(error instanceof Error ? error.message : '难度保存失败');
    } finally {
      setSavingLevel(false);
    }
  }

  const enabled = configured && canHoldToTalk(phase);
  const list = useRef<FlatList<Message>>(null);

  useEffect(() => {
    const abort = new AbortController();
    let active = true;
    setError(''); setConfigured(false); setMessages([]); setPhase('connecting');
    void createApi(server.baseURL)<Settings>('/settings', 'GET', undefined, abort.signal).then(settings => {
      if (!active) return;
      setConfigured(Boolean(settings.llm && settings.asr && settings.tts));
    }).catch(error => { if (active) setError(error instanceof Error ? error.message : '读取服务配置失败'); });
    const lifecycle = new ChatLifecycle(AppState.currentState ?? null, () => {
      if (!active) return;
      voice.dispose(); setPhase('disconnected'); setError('已暂停聊天，返回后点击重新连接。');
    });
    const audio = new NativeAudio(message => {
      if (!active) return;
      voice.dispose(); setError(message); setPhase('disconnected');
    }, () => lifecycle.ensurePermission(getRecordingPermissionsAsync, requestRecordingPermissionsAsync));
    const voice = new VoiceSession(server.baseURL, character.id, audio, {
      phase: setPhase, error: setError,
      discard: id => setMessages(rows => rows.filter(row => row.id !== id)),
      history: rows => { setMessages(rows); setHasMore(rows.length === 50); },
      message: message => setMessages(rows => [...rows.filter(row => row.id !== message.id), message].sort((a, b) => a.position - b.position)),
      patch: (id, patch) => setMessages(rows => rows.map(row => row.id === id ?
        { ...row, ...(typeof patch === 'function' ? patch(row) : patch) } : row)),
    });
    session.current = voice;
    const subscription = AppState.addEventListener('change', state => lifecycle.change(state));
    return () => {
      active = false; abort.abort(); subscription.remove(); lifecycle.dispose(); voice.dispose(); session.current = null;
    };
  }, [server.baseURL, character.id, retry]);

  async function older() {
    const voice = session.current;
    if (!voice?.conversationId || !messages[0] || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const rows = await createApi(server.baseURL)<Message[]>(`/conversations/${voice.conversationId}/messages?before=${messages[0].position}`);
      if (session.current !== voice) return;
      setMessages(current => [...rows, ...current]); setHasMore(rows.length === 50);
    } catch (error) { if (session.current === voice) setError(error instanceof Error ? error.message : '加载失败'); }
    finally { setLoadingOlder(false); }
  }

  return <SafeAreaView style={s.screen}>
    <View style={s.header}>
      <Pressable accessibilityRole="button" onPress={back}><Text style={s.link}>‹ 伙伴</Text></Pressable>
      <Text numberOfLines={1} style={[s.cardTitle, { flexShrink: 1 }]}>{character.name}</Text>
      <Coach messages={messages} disabled={phase === 'preparing' || phase === 'recording'} />
    </View>
    {!configured && <Text style={s.notice}>请先在电脑的 Web 设置中配置对话、语音识别和语音合成服务，再重新连接。</Text>}
    {error ? <Text accessibilityRole="alert" style={s.errorBanner}>{error}</Text> : null}
    <FlatList ref={list} data={messages} keyExtractor={item => String(item.id)} contentContainerStyle={s.chatList}
      onContentSizeChange={() => { if (!loadingOlder) list.current?.scrollToEnd({ animated: true }); }}
      ListHeaderComponent={hasMore ? <Button title={loadingOlder ? '加载中…' : '查看更早的消息'} onPress={() => void older()} disabled={loadingOlder} secondary /> : undefined}
      ListEmptyComponent={<View style={s.chatWelcome}><View style={s.orbit}><Text style={s.orbitText}>{character.name.slice(0, 1)}</Text></View>
        <Text style={s.title}>{character.name}，在这里等你</Text><Text style={s.description}>想说什么，就从那里开始。</Text></View>}
      renderItem={({ item }) => <View style={[s.message, item.role === 'user' && s.userMessage]}>
        <Text style={s.caption}>{item.role === 'user' ? '你' : character.name}</Text>
        <View style={[s.bubble, item.role === 'user' && s.userBubble]}><Text selectable style={s.messageText}>
          {item.role === 'assistant' && item.content ? messageRuns(item.content).map((run, i) =>
            <Text key={i} style={{
              fontWeight: run.bold ? '700' : undefined,
              fontStyle: run.italic || run.quote ? 'italic' : undefined,
              color: run.quote ? colors.muted : colors.ink,
              fontFamily: run.code ? Platform.select({ ios: 'Menlo', android: 'monospace' }) : undefined,
              backgroundColor: run.code ? colors.pale : undefined,
              textDecorationLine: run.href ? 'underline' : run.strike ? 'line-through' : undefined,
            }} onPress={run.href ? () => void Linking.openURL(run.href!).catch(() => setError('链接无法打开')) : undefined}>
              {run.text}
            </Text>) : item.content || (item.generationStatus === 'failed' ? '这次回复没有生成成功' : '正在想…')}
        </Text></View>
        {(item.generationStatus === 'failed' || item.playbackStatus === 'failed') &&
          <Text style={s.error}>{item.generationStatus === 'failed' ? '生成失败' : '语音未播放完成'}</Text>}
      </View>} />
    <View style={s.composer}>
      <Modal visible={choosingLevel} transparent animationType="fade" onRequestClose={() => setChoosingLevel(false)}>
        <View style={s.levelOverlay}>
          <ScrollView style={s.levelPanel} contentContainerStyle={{ paddingVertical: 20 }}>
            <Text style={s.cardTitle}>英语对话难度</Text>
            <Text style={s.caption}>仅对当前角色生效</Text>
            {Object.entries({ '': '难度不限', ...difficultyLabels }).map(([level, label]) => {
              const active = level === (difficulty ?? '');
              return <Pressable key={level} accessibilityRole="radio" accessibilityState={{ checked: active }}
                style={s.levelOption} onPress={() => void changeDifficulty(level)}>
                <Text style={s.link}>{level ? level + ' · ' : ''}{label}</Text>
                {active && <Text style={s.link}>✓</Text>}
              </Pressable>;
            })}
            <Button title="取消" secondary onPress={() => setChoosingLevel(false)} />
          </ScrollView>
        </View>
      </Modal>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center' }}>
        <Text style={s.caption}>{phaseLabels[phase]}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="对话难度" disabled={savingLevel || phase !== 'ready'}
          onPress={() => setChoosingLevel(true)}>
          <Text style={s.link}>{savingLevel ? '保存中…' : difficulty ? '难度 ' + difficulty : '难度不限'} ▾</Text>
        </Pressable>
        <Pressable accessibilityRole="button" hitSlop={6} disabled={!canHoldToTalk(phase)}
          onPress={() => setHold(value => !value)}>
          <Text style={{ color: colors.green, paddingVertical: 6 }}>切换到{hold ? '点击' : '按住'}说话</Text>
        </Pressable>
      </View>
      {hold && phase !== 'disconnected' ?
        <View accessibilityRole="button" accessibilityState={{ disabled: !enabled }}
          style={[s.button, !enabled && phase !== 'recording' && s.dim, cancel && { backgroundColor: colors.error }]}
          onStartShouldSetResponder={() => enabled}
          onResponderGrant={event => {
            startY.current = event.nativeEvent.pageY;
            setCancel(false);
            void session.current?.startRecording(true);
          }}
          onResponderMove={event => setCancel(startY.current - event.nativeEvent.pageY >= 60)}
          onResponderRelease={event => {
            session.current?.releaseHold(startY.current - event.nativeEvent.pageY >= 60);
            setCancel(false);
          }}
          onResponderTerminate={() => { session.current?.releaseHold(true); setCancel(false); }}>
          <Text style={s.buttonText}>{cancel ? '松开取消' : phase === 'recording' ? '松开发送' :
            enabled && phase !== 'ready' ? '按住打断并说话' : '按住说话'}</Text>
        </View> :
      <Button title={phase === 'recording' ? '■　说完了，发送' : phase === 'playing' ? '■　停止播放' : phase === 'disconnected' ? '重新连接' : '●　点击开始说话'}
        disabled={phase !== 'disconnected' && phase !== 'playing' && (!configured || !['ready', 'recording'].includes(phase))}
        onPress={() => {
          if (phase === 'disconnected') setRetry(value => value + 1);
          else if (phase === 'recording') void session.current?.finishRecording();
          else if (phase === 'playing') session.current?.stopPlayback();
          else void session.current?.startRecording();
        }} />}
      <Text style={s.caption}>{hold ? '松开发送，上滑取消。' : phase === 'recording' ? '慢慢说，说完后点击发送。' : '无需组织完美的句子。'}</Text>
    </View>
  </SafeAreaView>;
}

export default function App() {
  const [server, setServer] = useState<DiscoveredServer>();
  const [character, setCharacter] = useState<Character>();
  const connect = useCallback((found: DiscoveredServer) => { setCharacter(undefined); setServer(found); }, []);
  return <SafeAreaProvider><StatusBar barStyle="dark-content" />
    {!server ? <ServerSearch connect={connect} /> : character ?
      <Chat key={`${server.instanceId}:${character.id}`} server={server} character={character} back={() => setCharacter(undefined)} /> :
      <CharacterList server={server} select={setCharacter} disconnect={() => { setCharacter(undefined); setServer(undefined); }} />}
  </SafeAreaProvider>;
}

const s = StyleSheet.create({
  levelOverlay: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: '#152e2555' },
  levelPanel: { flexGrow: 0, width: '85%', maxWidth: 360, maxHeight: '80%', paddingHorizontal: 22, backgroundColor: colors.panel, borderRadius: 20 },
  levelOption: { minHeight: 46, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderBottomWidth: 1, borderBottomColor: colors.border },
  screen: { flex: 1, backgroundColor: colors.background }, grow: { flex: 1 },
  header: { paddingHorizontal: 22, paddingVertical: 18, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderBottomWidth: 1, borderBottomColor: colors.border },
  brand: { fontSize: 27, fontWeight: '700', letterSpacing: 4, color: colors.green },
  title: { fontSize: 25, lineHeight: 36, color: colors.ink, fontWeight: '600', marginBottom: 12 },
  description: { color: colors.muted, fontSize: 16, lineHeight: 27, marginBottom: 24 },
  caption: { color: colors.muted, fontSize: 13, lineHeight: 21 },
  searchBody: { flex: 1, justifyContent: 'center', padding: 28 },
  orbit: { alignSelf: 'center', width: 124, height: 124, borderRadius: 62, backgroundColor: colors.pale, alignItems: 'center', justifyContent: 'center', marginVertical: 35 },
  orbitText: { fontSize: 58, color: colors.green }, spinner: { marginBottom: 20 },
  list: { padding: 22, gap: 14, flexGrow: 1 },
  card: { backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.border, borderRadius: 22, padding: 20, marginBottom: 12 },
  cardTitle: { fontSize: 18, fontWeight: '600', color: colors.ink },
  row: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  avatar: { width: 52, height: 52, borderRadius: 18, backgroundColor: colors.pale, alignItems: 'center', justifyContent: 'center' },
  avatarText: { fontSize: 25, color: colors.green }, link: { color: colors.green, fontSize: 15, paddingVertical: 8 },
  button: { backgroundColor: colors.green, borderRadius: 25, paddingHorizontal: 24, paddingVertical: 17, alignItems: 'center', marginVertical: 8 },
  buttonText: { color: '#fff', fontSize: 16, fontWeight: '600' },
  secondary: { backgroundColor: 'transparent', borderWidth: 1, borderColor: colors.border },
  secondaryText: { color: colors.green }, dim: { opacity: 0.45 },
  error: { color: colors.error, fontSize: 13, lineHeight: 22, marginVertical: 8 },
  errorBanner: { color: colors.error, paddingHorizontal: 22, paddingVertical: 12, backgroundColor: '#f7eae2' },
  notice: { backgroundColor: colors.pale, color: colors.green, padding: 16, lineHeight: 22 },
  form: { padding: 26 }, label: { marginTop: 20, marginBottom: 8, color: colors.ink, fontSize: 15 },
  input: { backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.border, borderRadius: 15, padding: 15, color: colors.ink, fontSize: 16 },
  prompt: { minHeight: 200, marginBottom: 20 },
  chatList: { flexGrow: 1, padding: 20 }, chatWelcome: { flex: 1, justifyContent: 'center', alignItems: 'center', paddingVertical: 30 },
  message: { alignSelf: 'flex-start', maxWidth: '90%', marginVertical: 12, alignItems: 'flex-start', gap: 5 },
  userMessage: { alignSelf: 'flex-end', alignItems: 'flex-end' },
  bubble: { backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.border, borderRadius: 20, paddingHorizontal: 17, paddingVertical: 13 },
  userBubble: { backgroundColor: colors.pale }, messageText: { color: colors.ink, fontSize: 17, lineHeight: 27 },
  composer: { paddingHorizontal: 25, paddingTop: 14, paddingBottom: 10, borderTopWidth: 1, borderTopColor: colors.border, alignItems: 'stretch' },
});
