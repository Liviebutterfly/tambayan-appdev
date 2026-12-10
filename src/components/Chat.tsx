import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { supabase } from '../../utils/supabase';
import { avatarOptions, getAvatarIndexFromUrl } from '../../utils/helpers';
import { Image } from 'react-native';

type Props = {
  userId: string;
};

type Profile = {
  id: string;
  username: string | null;
  avatar_url: string | null;
};

type Conversation = {
  id: string;
  updated_at: string;
  otherUser: Profile | null;
  lastReadAt: string;
  lastMessage: string;
  unreadCount: number;
};

type Message = {
  id: number;
  conversation_id: string;
  sender_id: string;
  body: string;
  created_at: string;
};

export default function Chat({ userId }: Props) {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [selectedConversation, setSelectedConversation] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [showPeople, setShowPeople] = useState(false);

  const selectedConversationInfo = useMemo(
    () => conversations.find((conversation) => conversation.id === selectedConversation) ?? null,
    [conversations, selectedConversation],
  );

  const loadConversations = async () => {
    setLoading(true);

    const { data: ownParticipants, error: ownError } = await supabase
      .from('conversation_participants')
      .select('conversation_id,last_read_at')
      .eq('user_id', userId);

    if (ownError) {
      console.warn('chat conversations error', ownError);
      setLoading(false);
      return;
    }

    const conversationIds = (ownParticipants ?? []).map((row) => row.conversation_id);
    if (conversationIds.length === 0) {
      setConversations([]);
      setLoading(false);
      return;
    }

    const [{ data: conversationRows }, { data: participantRows }, { data: messageRows }] = await Promise.all([
      supabase
        .from('conversations')
        .select('id,updated_at')
        .in('id', conversationIds)
        .order('updated_at', { ascending: false }),
      supabase
        .from('conversation_participants')
        .select('conversation_id,user_id,last_read_at')
        .in('conversation_id', conversationIds),
      supabase
        .from('messages')
        .select('id,conversation_id,sender_id,body,created_at')
        .in('conversation_id', conversationIds)
        .order('created_at', { ascending: false })
        .limit(500),
    ]);

    const otherUserIds = Array.from(new Set(
      (participantRows ?? [])
        .filter((row) => row.user_id !== userId)
        .map((row) => row.user_id),
    ));

    const { data: profileRows } = await supabase
      .from('profiles')
      .select('id,username,avatar_url')
      .in('id', otherUserIds);

    const profileMap = new Map((profileRows ?? []).map((profile) => [profile.id, profile as Profile]));
    const ownMap = new Map((ownParticipants ?? []).map((row) => [row.conversation_id, row.last_read_at]));
    const messageMap = new Map<string, Message[]>();

    for (const message of (messageRows ?? []) as Message[]) {
      const existing = messageMap.get(message.conversation_id) ?? [];
      existing.push(message);
      messageMap.set(message.conversation_id, existing);
    }

    const nextConversations = (conversationRows ?? []).map((conversation) => {
      const participantRowsForConversation = (participantRows ?? []).filter(
        (row) => row.conversation_id === conversation.id,
      );
      const otherParticipant = participantRowsForConversation.find((row) => row.user_id !== userId);
      const conversationMessages = messageMap.get(conversation.id) ?? [];
      const lastReadAt = String(ownMap.get(conversation.id) ?? conversation.updated_at);
      const unreadCount = conversationMessages.filter(
        (message) => message.sender_id !== userId && message.created_at > lastReadAt,
      ).length;

      return {
        id: conversation.id,
        updated_at: conversation.updated_at,
        otherUser: otherParticipant ? profileMap.get(otherParticipant.user_id) ?? null : null,
        lastReadAt,
        lastMessage: conversationMessages[0]?.body ?? 'Start a conversation',
        unreadCount,
      };
    });

    setConversations(nextConversations);
    setLoading(false);
  };

  const loadPeople = async (query = '') => {
    let request = supabase
      .from('profiles')
      .select('id,username,avatar_url')
      .neq('id', userId)
      .limit(30);

    if (query.trim()) {
      request = request.ilike('username', `%${query.trim()}%`);
    }

    const { data, error } = await request;
    if (!error) {
      setProfiles((data ?? []) as Profile[]);
    }
  };

  const loadMessages = async (conversationId: string) => {
    const { data, error } = await supabase
      .from('messages')
      .select('id,conversation_id,sender_id,body,created_at')
      .eq('conversation_id', conversationId)
      .order('created_at', { ascending: true })
      .limit(100);

    if (error) {
      console.warn('chat messages error', error);
      return;
    }

    setMessages((data ?? []) as Message[]);
  };

  const markConversationRead = async (conversationId: string) => {
    await supabase
      .from('conversation_participants')
      .update({ last_read_at: new Date().toISOString() })
      .eq('conversation_id', conversationId)
      .eq('user_id', userId);
  };

  const openConversation = async (conversationId: string) => {
    setSelectedConversation(conversationId);
    setShowPeople(false);
    await loadMessages(conversationId);
    await markConversationRead(conversationId);
  };

  const startConversation = async (profile: Profile) => {
    const { data, error } = await supabase.rpc('create_direct_conversation', {
      p_member_id: profile.id,
    });

    if (error) {
      console.warn('start chat error', error);
      return;
    }

    await loadConversations();
    if (data) {
      await openConversation(String(data));
    }
  };

  const sendMessage = async () => {
    const body = draft.trim();
    if (!body || !selectedConversation || sending) return;

    setSending(true);
    const { data, error } = await supabase
      .from('messages')
      .insert({
        conversation_id: selectedConversation,
        sender_id: userId,
        body,
      })
      .select('id,conversation_id,sender_id,body,created_at')
      .single();

    if (error) {
      console.warn('send message error', error);
      setSending(false);
      return;
    }

    await supabase
      .from('conversations')
      .update({ updated_at: new Date().toISOString() })
      .eq('id', selectedConversation);

    setMessages((current) => [...current, data as Message]);
    setDraft('');
    setSending(false);
    void loadConversations();
  };

  useEffect(() => {
    void loadConversations();
    void loadPeople();

    const channel = supabase
      .channel('chat-messages')
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'messages' },
        (payload) => {
          const message = payload.new as Message;
          if (message.conversation_id === selectedConversation) {
            setMessages((current) =>
              current.some((item) => item.id === message.id) ? current : [...current, message],
            );
            void markConversationRead(message.conversation_id);
          }
          void loadConversations();
        },
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [userId, selectedConversation]);

  useEffect(() => {
    void loadPeople(search);
  }, [search]);

  const avatarForProfile = (profile: Profile | null) => {
    const index = getAvatarIndexFromUrl(profile?.avatar_url);
    return index !== null ? avatarOptions[index] : null;
  };

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={90}
    >
      <View style={styles.header}>
        {selectedConversation ? (
          <Pressable style={styles.backButton} onPress={() => setSelectedConversation(null)}>
            <Text style={styles.backButtonText}>Inbox</Text>
          </Pressable>
        ) : null}
        <Text style={styles.headerTitle}>
          {selectedConversationInfo?.otherUser?.username ?? (selectedConversation ? 'Chat' : 'Messages')}
        </Text>
        {!selectedConversation ? (
          <Pressable style={styles.newButton} onPress={() => setShowPeople((current) => !current)}>
            <Text style={styles.newButtonText}>New</Text>
          </Pressable>
        ) : null}
      </View>

      {showPeople && !selectedConversation ? (
        <View style={styles.peoplePanel}>
          <TextInput
            style={styles.searchInput}
            value={search}
            onChangeText={setSearch}
            placeholder="Search people"
            placeholderTextColor="#7a84a0"
          />
          <FlatList
            data={profiles}
            keyExtractor={(profile) => profile.id}
            keyboardShouldPersistTaps="handled"
            renderItem={({ item }) => {
              const avatar = avatarForProfile(item);
              return (
                <Pressable style={styles.personRow} onPress={() => void startConversation(item)}>
                  <View style={styles.avatar}>
                    {avatar ? <Image source={avatar} style={styles.avatarImage} /> : (
                      <Text style={styles.avatarText}>{item.username?.charAt(0).toUpperCase() ?? '?'}</Text>
                    )}
                  </View>
                  <Text style={styles.personName}>{item.username || 'Tambayan user'}</Text>
                </Pressable>
              );
            }}
            ListEmptyComponent={<Text style={styles.emptyText}>No people found.</Text>}
          />
        </View>
      ) : selectedConversation ? (
        <View style={styles.thread}>
          <FlatList
            data={messages}
            keyExtractor={(message) => String(message.id)}
            contentContainerStyle={styles.messagesContent}
            renderItem={({ item }) => {
              const mine = item.sender_id === userId;
              return (
                <View style={[styles.messageRow, mine ? styles.myMessageRow : styles.theirMessageRow]}>
                  <View style={[styles.messageBubble, mine ? styles.myMessage : styles.theirMessage]}>
                    <Text style={[styles.messageText, mine && styles.myMessageText]}>{item.body}</Text>
                  </View>
                  <Text style={styles.messageTime}>
                    {new Date(item.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </Text>
                </View>
              );
            }}
          />
          <View style={styles.composer}>
            <TextInput
              style={styles.composerInput}
              value={draft}
              onChangeText={setDraft}
              placeholder="Write a message"
              placeholderTextColor="#7a84a0"
              multiline
            />
            <Pressable
              style={[styles.sendButton, (!draft.trim() || sending) && styles.sendButtonDisabled]}
              onPress={() => void sendMessage()}
              disabled={!draft.trim() || sending}
            >
              <Text style={styles.sendButtonText}>{sending ? '...' : 'Send'}</Text>
            </Pressable>
          </View>
        </View>
      ) : (
        <View style={styles.inbox}>
          {loading ? (
            <ActivityIndicator color="#f7a7a8" style={{ marginTop: 24 }} />
          ) : conversations.length === 0 ? (
            <View style={styles.emptyState}>
              <Text style={styles.emptyStateTitle}>No chats yet</Text>
              <Text style={styles.emptyText}>Tap New to start a direct message.</Text>
            </View>
          ) : (
            <FlatList
              data={conversations}
              keyExtractor={(conversation) => conversation.id}
              renderItem={({ item }) => {
                const avatar = avatarForProfile(item.otherUser);
                return (
                  <Pressable
                    style={styles.conversationRow}
                    onPress={() => void openConversation(item.id)}
                  >
                    <View style={styles.avatar}>
                      {avatar ? <Image source={avatar} style={styles.avatarImage} /> : (
                        <Text style={styles.avatarText}>
                          {item.otherUser?.username?.charAt(0).toUpperCase() ?? '?'}
                        </Text>
                      )}
                    </View>
                    <View style={styles.conversationText}>
                      <Text style={styles.personName}>{item.otherUser?.username || 'Tambayan user'}</Text>
                      <Text style={styles.lastMessage} numberOfLines={1}>{item.lastMessage}</Text>
                    </View>
                    {item.unreadCount > 0 ? (
                      <View style={styles.unreadBadge}>
                        <Text style={styles.unreadText}>{item.unreadCount}</Text>
                      </View>
                    ) : null}
                  </Pressable>
                );
              }}
            />
          )}
        </View>
      )}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#5e688b' },
  header: {
    minHeight: 64,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
    borderBottomWidth: 1,
    borderBottomColor: '#37405f',
  },
  headerTitle: { color: '#fff2f1', fontSize: 18, fontWeight: '700' },
  backButton: {
    position: 'absolute',
    left: 16,
    paddingVertical: 8,
    paddingHorizontal: 10,
  },
  backButtonText: { color: '#ffdbb7', fontWeight: '600' },
  newButton: {
    position: 'absolute',
    right: 16,
    backgroundColor: '#f7a7a8',
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  newButtonText: { color: '#5e688b', fontWeight: '700' },
  inbox: { flex: 1 },
  peoplePanel: { flex: 1, padding: 16 },
  searchInput: {
    backgroundColor: '#fff2f1',
    color: '#5e688b',
    borderRadius: 999,
    paddingHorizontal: 16,
    paddingVertical: 12,
    marginBottom: 12,
  },
  personRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
    gap: 12,
  },
  conversationRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#6c7599',
  },
  avatar: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: '#fff2f1',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  avatarImage: { width: 48, height: 48, borderRadius: 24 },
  avatarText: { color: '#5e688b', fontSize: 18, fontWeight: '700' },
  conversationText: { flex: 1, marginLeft: 12 },
  personName: { color: '#fff2f1', fontSize: 16, fontWeight: '700' },
  lastMessage: { color: '#ffdbb7', marginTop: 4, fontSize: 13 },
  unreadBadge: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: '#f7a7a8',
    alignItems: 'center',
    justifyContent: 'center',
  },
  unreadText: { color: '#5e688b', fontSize: 12, fontWeight: '700' },
  thread: { flex: 1 },
  messagesContent: { padding: 16, paddingBottom: 8 },
  messageRow: { maxWidth: '78%', marginBottom: 10 },
  myMessageRow: { alignSelf: 'flex-end', alignItems: 'flex-end' },
  theirMessageRow: { alignSelf: 'flex-start', alignItems: 'flex-start' },
  messageBubble: { borderRadius: 16, paddingHorizontal: 12, paddingVertical: 9 },
  myMessage: { backgroundColor: '#f7a7a8', borderBottomRightRadius: 4 },
  theirMessage: { backgroundColor: '#fff2f1', borderBottomLeftRadius: 4 },
  messageText: { color: '#5e688b', fontSize: 15 },
  myMessageText: { color: '#5e688b' },
  messageTime: { color: '#dfe3f3', fontSize: 10, marginTop: 4 },
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 8,
    padding: 12,
    backgroundColor: '#fff2f1',
  },
  composerInput: {
    flex: 1,
    maxHeight: 100,
    minHeight: 44,
    borderRadius: 22,
    backgroundColor: '#ffffff',
    color: '#5e688b',
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  sendButton: {
    height: 44,
    minWidth: 58,
    borderRadius: 22,
    backgroundColor: '#f7a7a8',
    alignItems: 'center',
    justifyContent: 'center',
  },
  sendButtonDisabled: { opacity: 0.45 },
  sendButtonText: { color: '#5e688b', fontWeight: '700' },
  emptyState: { alignItems: 'center', paddingTop: 40 },
  emptyStateTitle: { color: '#fff2f1', fontSize: 18, fontWeight: '700', marginBottom: 6 },
  emptyText: { color: '#ffdbb7', textAlign: 'center' },
});
