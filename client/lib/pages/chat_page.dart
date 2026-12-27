import 'dart:async';
import 'dart:io';

import 'package:file_picker/file_picker.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:image_picker/image_picker.dart';
import 'package:path_provider/path_provider.dart';
import 'package:permission_handler/permission_handler.dart';
import 'package:record/record.dart';

import '../api/api_client.dart';
import '../app_theme.dart';
import '../models/models.dart';
import '../services/app_state.dart';
import '../services/sse_service.dart';
import '../services/voice_player.dart';
import '../widgets/common.dart';
import '../widgets/message_bubble.dart';
import 'group_settings_page.dart';

const _emojis =
    '😀 😄 😁 😂 🤣 😊 😍 🥰 😘 😜 🤪 🤔 🤗 😴 😎 🥳 😭 😢 😡 🤯 '
    '👍 👎 👏 🙏 💪 🔥 ❤️ 💔 🎉 ✨ 🌹 🍻 ☕ 🍚 🐱 🐶 🌙 ⭐ 💯 ✅';

String _mimeFor(String name) {
  final ext = name.toLowerCase().split('.').last;
  return switch (ext) {
    'jpg' || 'jpeg' => 'image/jpeg',
    'png' => 'image/png',
    'gif' => 'image/gif',
    'webp' => 'image/webp',
    'bmp' => 'image/bmp',
    'mp4' => 'video/mp4',
    'mov' => 'video/quicktime',
    'webm' => 'video/webm',
    'mkv' => 'video/x-matroska',
    'm4a' => 'audio/mp4',
    'aac' => 'audio/aac',
    'mp3' => 'audio/mpeg',
    'wav' => 'audio/wav',
    'ogg' || 'opus' => 'audio/ogg',
    _ => 'application/octet-stream',
  };
}

String _kindFor(String name) {
  final mime = _mimeFor(name);
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'voice';
  return 'file';
}

/// 聊天页（单聊 / 群聊共用）。peerId 与 groupId 二选一。
/// 窄屏时由 Navigator 推入（showBack=true），
/// 宽屏时作为右栏嵌入（showBack=false，key 按会话区分）。
/// highlightMessageId 非空时（全局搜索跳入）定位并高亮该消息。
class ChatPage extends StatefulWidget {
  final AppState state;
  final int? peerId;
  final int? groupId;
  final bool showBack;
  final int? highlightMessageId;
  const ChatPage({
    super.key,
    required this.state,
    this.peerId,
    this.groupId,
    this.showBack = true,
    this.highlightMessageId,
  }) : assert(peerId != null || groupId != null);

  @override
  State<ChatPage> createState() => _ChatPageState();
}

class _ChatPageState extends State<ChatPage> {
  final List<Message> _messages = []; // 按 id 升序
  bool _loading = true;
  bool _hasMore = false;
  bool _loadingOlder = false;
  String? _error;
  Message? _quoteTarget;
  bool _sending = false;
  bool _uploading = false;
  double _uploadProgress = 0;

  final _input = TextEditingController();
  final _scroll = ScrollController();
  StreamSubscription<SseEvent>? _eventSub;
  StreamSubscription<void>? _reconnectSub;
  DateTime _lastTypingSent = DateTime.fromMillisecondsSinceEpoch(0);

  // 面板：none | emoji | more
  String _panel = 'none';
  bool _voiceMode = false;

  // 录音
  final AudioRecorder _recorder = AudioRecorder();
  bool _recording = false;
  bool _cancelArmed = false;
  DateTime? _recordStart;
  Timer? _recordTimer;
  int _recordSeconds = 0;

  AppState get state => widget.state;
  bool get isGroup => widget.groupId != null;
  User? get peer =>
      widget.peerId == null ? null : state.summaryOf(widget.peerId!)?.user;
  Group? get group =>
      widget.groupId == null ? null : state.groupOf(widget.groupId!);

  /// 群成员（@选择 / 发送者昵称用），详情拉到后填充。
  List<GroupMember> get _members => group?.members ?? const [];

  /// 已选 @：userId -> 昵称。发送时按正文里是否还有「@昵称」过滤。
  final Map<int, String> _mentionNames = {};

  /// 输入框末尾正在输入的 @片段（null = 不在 @ 状态）。
  String? _mentionQuery;

  int? _highlightId;

  @override
  void initState() {
    super.initState();
    _highlightId = widget.highlightMessageId;
    if (isGroup) {
      state.currentGroupId = widget.groupId;
      state.markGroupRead(widget.groupId!);
      unawaited(_loadGroupDetail());
    } else {
      state.currentPeerId = widget.peerId;
      state.markRead(widget.peerId!);
    }
    _eventSub = state.events.listen(_onEvent);
    _reconnectSub = state.reconnects.listen((_) => _refreshIncremental());
    _scroll.addListener(_onScroll);
    _loadInitial();
  }

  /// 拉群详情（成员列表供 @ 与昵称显示，公告供顶部横幅）。
  Future<void> _loadGroupDetail() async {
    try {
      final detail = await state.api!.group(widget.groupId!);
      state.upsertGroup(detail);
      if (mounted) setState(() {});
    } catch (_) {}
  }

  void _markCurrentRead() {
    if (isGroup) {
      state.markGroupRead(widget.groupId!);
    } else {
      state.markRead(widget.peerId!);
    }
  }

  @override
  void dispose() {
    if (state.currentPeerId == widget.peerId) state.currentPeerId = null;
    if (state.currentGroupId == widget.groupId) state.currentGroupId = null;
    _eventSub?.cancel();
    _reconnectSub?.cancel();
    _recordTimer?.cancel();
    _recorder.dispose();
    voicePlayer.stop();
    _input.dispose();
    _scroll.dispose();
    super.dispose();
  }

  // -------------------------------------------------------------- 数据

  Future<void> _loadInitial() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final (msgs, hasMore) = await _fetchMessages(limit: 40);
      if (!mounted) return;
      setState(() {
        _messages
          ..clear()
          ..addAll(msgs);
        _hasMore = hasMore;
        _loading = false;
      });
      _markCurrentRead();
      unawaited(_locateHighlight());
    } on ApiException catch (e) {
      if (mounted) {
        setState(() {
          _loading = false;
          _error = e.message;
        });
      }
    }
  }

  Future<(List<Message>, bool)> _fetchMessages({
    required int limit,
    int? before,
  }) {
    if (isGroup) {
      return state.api!.groupMessages(
        groupId: widget.groupId!,
        limit: limit,
        before: before,
        myId: state.me?.id,
      );
    }
    return state.api!.messages(
      peer: widget.peerId!,
      limit: limit,
      before: before,
      myId: state.me?.id,
    );
  }

  /// 搜索定位：目标不在已加载范围时逐页往前拉（最多 10 页），
  /// 找到后滚到附近并高亮几秒。
  Future<void> _locateHighlight() async {
    final target = _highlightId;
    if (target == null) return;
    var pages = 0;
    while (mounted &&
        !_messages.any((m) => m.id == target) &&
        _hasMore &&
        pages < 10) {
      await _loadOlder();
      pages++;
    }
    if (!mounted) return;
    final index = _messages.indexWhere((m) => m.id == target);
    if (index < 0) {
      showToast(context, '消息太久远，未能定位，可上拉继续查找');
      return;
    }
    // reverse 列表：目标的滚动偏移约等于它之后消息数 × 平均高度（估算）
    final afterCount = _messages.length - 1 - index;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!_scroll.hasClients) return;
      final max = _scroll.position.maxScrollExtent;
      final offset = (afterCount * 76.0).clamp(0.0, max);
      _scroll.animateTo(
        offset,
        duration: const Duration(milliseconds: 350),
        curve: Curves.easeOut,
      );
    });
    Timer(const Duration(seconds: 4), () {
      if (mounted && _highlightId == target) {
        setState(() => _highlightId = null);
      }
    });
  }

  /// 重连后增量：拉最新一页并按 id 合并（API 只有 before 分页）。
  Future<void> _refreshIncremental() async {
    try {
      final (msgs, _) = await _fetchMessages(limit: 40);
      if (!mounted) return;
      final byId = {for (final m in _messages) m.id: m};
      for (final m in msgs) {
        byId[m.id] = m;
      }
      setState(() {
        _messages
          ..clear()
          ..addAll(byId.values.toList()..sort((a, b) => a.id.compareTo(b.id)));
      });
      _markCurrentRead();
    } catch (_) {}
  }

  Future<void> _loadOlder() async {
    if (_loadingOlder || !_hasMore || _messages.isEmpty) return;
    _loadingOlder = true;
    try {
      final (msgs, hasMore) = await _fetchMessages(
        limit: 40,
        before: _messages.first.id,
      );
      if (!mounted) return;
      final existing = _messages.map((m) => m.id).toSet();
      setState(() {
        _messages.insertAll(0, msgs.where((m) => !existing.contains(m.id)));
        _hasMore = hasMore;
      });
    } catch (_) {
      if (mounted) showToast(context, '加载历史消息失败');
    } finally {
      _loadingOlder = false;
    }
  }

  void _onScroll() {
    // reverse 列表：滚到顶 = position 接近 maxScrollExtent
    if (_scroll.hasClients &&
        _scroll.position.pixels > _scroll.position.maxScrollExtent - 240) {
      _loadOlder();
    }
  }

  void _onEvent(SseEvent event) {
    switch (event.type) {
      case 'message':
      case 'group-message':
        final raw = event.data['message'];
        if (raw is! Map) return;
        final m = Message.fromJson(
          Map<String, dynamic>.from(raw),
          myId: state.me?.id,
        );
        if (isGroup) {
          final gid = m.groupId ?? (event.data['groupId'] as num?)?.toInt();
          if (gid != widget.groupId) return;
        } else {
          if (m.isGroup) return;
          final peerId = m.mine ? m.receiverId : m.senderId;
          if (peerId != widget.peerId) return;
        }
        if (_messages.any((x) => x.id == m.id)) return;
        setState(() => _messages.add(m));
        _markCurrentRead();
      case 'read':
        _onReadEvent(event.data);
      case 'group-announcement':
        if (isGroup &&
            (event.data['groupId'] as num?)?.toInt() == widget.groupId) {
          setState(() {}); // 公告已由 AppState 更新，刷新横幅
        }
      case 'group:removed':
        if (isGroup &&
            (event.data['groupId'] as num?)?.toInt() == widget.groupId) {
          if (mounted && widget.showBack) {
            showToast(context, '你已被移出该群聊');
            Navigator.of(context).maybePop();
          }
        }
      case 'recall':
        final id = (event.data['id'] as num?)?.toInt();
        final i = _messages.indexWhere((m) => m.id == id);
        if (i >= 0) {
          setState(() => _messages[i] = _messages[i].copyWith(recalled: true));
        }
      case 'delete':
        final id = (event.data['id'] as num?)?.toInt();
        setState(() => _messages.removeWhere((m) => m.id == id));
      case 'typing':
        if (!isGroup &&
            (event.data['userId'] as num?)?.toInt() == widget.peerId) {
          setState(() {}); // 刷新副标题（isTyping 由 AppState 维护）
        }
    }
  }

  /// 已读回执：单聊对方读了我的消息 / 群聊有人读了。
  /// 容错多种下发形态：{peerId|groupId, readAt|readCount, messageId?, upToId?}。
  void _onReadEvent(Map<String, dynamic> data) {
    final readAtRaw = data['readAt'];
    final readAt = readAtRaw == null
        ? DateTime.now()
        : DateTime.tryParse('$readAtRaw')?.toLocal() ?? DateTime.now();
    final messageId = (data['messageId'] as num?)?.toInt();
    final upToId = (data['upToId'] ?? data['lastReadMessageId'] as num?)
        ?.toInt();
    var changed = false;
    if (isGroup) {
      final gid = (data['groupId'] as num?)?.toInt();
      if (gid != null && gid != widget.groupId) return;
      // 我自己读的回声不算别人已读
      final readerId =
          (data['readerId'] ?? data['userId'] as num?)?.toInt();
      if (readerId != null && readerId == state.me?.id) return;
      final readCount = (data['readCount'] as num?)?.toInt();
      for (var i = 0; i < _messages.length; i++) {
        final m = _messages[i];
        if (!m.mine) continue;
        if (messageId != null && m.id != messageId) continue;
        if (upToId != null && m.id > upToId) continue;
        // 没给 readCount 时至少 +1（有人读了），不倒退
        final next = readCount ?? ((m.readCount ?? 0) + 1);
        if (next > (m.readCount ?? 0)) {
          _messages[i] = m.copyWith(readCount: next);
          changed = true;
        }
      }
    } else {
      final peerId = (data['peerId'] ?? data['userId'] as num?)?.toInt();
      if (peerId != null && peerId != widget.peerId) return;
      if ((data['groupId'] as num?) != null) return;
      for (var i = 0; i < _messages.length; i++) {
        final m = _messages[i];
        if (!m.mine || m.readAt != null) continue;
        if (messageId != null && m.id != messageId) continue;
        if (upToId != null && m.id > upToId) continue;
        _messages[i] = m.copyWith(readAt: readAt);
        changed = true;
      }
    }
    if (changed && mounted) setState(() {});
  }

  void _appendSent(Message m) {
    if (!_messages.any((x) => x.id == m.id)) {
      setState(() => _messages.add(m));
    }
    state.onLocalMessageSent(m);
  }

  // -------------------------------------------------------------- 发送

  /// 当前正文里仍然存在的 @成员 id。
  List<int> _activeMentions(String text) => [
    for (final entry in _mentionNames.entries)
      if (text.contains('@${entry.value}')) entry.key,
  ];

  Future<void> _sendText() async {
    final text = _input.text.trim();
    if (text.isEmpty || _sending) return;
    _sending = true;
    final quote = _quoteTarget;
    final mentions = isGroup ? _activeMentions(text) : const <int>[];
    final savedMentions = Map<int, String>.of(_mentionNames);
    _input.clear();
    setState(() {
      _quoteTarget = null;
      _mentionQuery = null;
      _mentionNames.clear();
    });
    try {
      final m = isGroup
          ? await state.api!.sendGroupMessage(
              groupId: widget.groupId!,
              type: 'text',
              content: text,
              quoteId: quote?.id,
              mentions: mentions,
              myId: state.me?.id,
            )
          : await state.api!.sendMessage(
              to: widget.peerId!,
              type: 'text',
              content: text,
              quoteId: quote?.id,
              myId: state.me?.id,
            );
      _appendSent(m);
    } on ApiException catch (e) {
      _input.text = text;
      _mentionNames.addAll(savedMentions);
      if (mounted) showToast(context, '发送失败：${e.message}');
    } finally {
      _sending = false;
    }
  }

  Future<void> _sendMediaFile({
    required List<int> bytes,
    required String fileName,
    required String type,
    num? duration,
  }) async {
    if (_uploading) return;
    setState(() {
      _uploading = true;
      _uploadProgress = 0;
    });
    try {
      final up = await state.api!.upload(
        bytes,
        fileName: fileName,
        mime: _mimeFor(fileName),
        onProgress: (p) {
          if (mounted) setState(() => _uploadProgress = p);
        },
      );
      final m = isGroup
          ? await state.api!.sendGroupMessage(
              groupId: widget.groupId!,
              type: type,
              mediaUrl: up.url,
              mediaName: up.name.isEmpty ? fileName : up.name,
              duration: duration,
              quoteId: _quoteTarget?.id,
              myId: state.me?.id,
            )
          : await state.api!.sendMessage(
              to: widget.peerId!,
              type: type,
              mediaUrl: up.url,
              mediaName: up.name.isEmpty ? fileName : up.name,
              duration: duration,
              quoteId: _quoteTarget?.id,
              myId: state.me?.id,
            );
      if (mounted) setState(() => _quoteTarget = null);
      _appendSent(m);
    } on ApiException catch (e) {
      if (mounted) showToast(context, '发送失败：${e.message}');
    } catch (e) {
      if (mounted) showToast(context, '发送失败：$e');
    } finally {
      if (mounted) setState(() => _uploading = false);
    }
  }

  Future<void> _pickImage(ImageSource source) async {
    try {
      final picked = await ImagePicker().pickImage(source: source);
      if (picked == null) return;
      final bytes = await picked.readAsBytes();
      await _sendMediaFile(bytes: bytes, fileName: picked.name, type: 'image');
    } catch (e) {
      if (mounted) showToast(context, '选择图片失败：$e');
    }
  }

  Future<void> _pickVideo() async {
    try {
      final picked = await ImagePicker().pickVideo(source: ImageSource.gallery);
      if (picked == null) return;
      final bytes = await picked.readAsBytes();
      await _sendMediaFile(bytes: bytes, fileName: picked.name, type: 'video');
    } catch (e) {
      if (mounted) showToast(context, '选择视频失败：$e');
    }
  }

  Future<void> _pickFile() async {
    try {
      final file = await FilePicker.pickFile(
        type: FileType.custom,
        allowedExtensions: const [
          'jpg',
          'jpeg',
          'png',
          'gif',
          'webp',
          'bmp',
          'mp4',
          'mov',
          'webm',
          'mkv',
          'm4a',
          'aac',
          'mp3',
          'wav',
          'ogg',
          'opus',
        ],
      );
      if (file == null) return;
      final kind = _kindFor(file.name);
      if (kind == 'file') {
        if (mounted) showToast(context, '暂只支持发送图片、视频和语音文件');
        return;
      }
      final bytes = await file.readAsBytes();
      await _sendMediaFile(bytes: bytes, fileName: file.name, type: kind);
    } catch (e) {
      if (mounted) showToast(context, '选择文件失败：$e');
    }
  }

  // -------------------------------------------------------------- 录音

  Future<bool> _ensureMicPermission() async {
    if (Platform.isAndroid || Platform.isIOS) {
      final status = await Permission.microphone.request();
      if (!status.isGranted) {
        if (mounted) showToast(context, '没有麦克风权限，无法录制语音');
        return false;
      }
    }
    final ok = await _recorder.hasPermission();
    if (!ok && mounted) showToast(context, '没有麦克风权限，无法录制语音');
    return ok;
  }

  Future<void> _startRecording() async {
    if (_recording) return;
    if (!await _ensureMicPermission()) return;
    // Windows 的 record 实现对 wav 支持最稳；安卓/iOS 用 AAC(m4a)
    final isWindows = Platform.isWindows;
    final dir = await getTemporaryDirectory();
    final ext = isWindows ? 'wav' : 'm4a';
    final path =
        '${dir.path}/tmessage_voice_${DateTime.now().millisecondsSinceEpoch}.$ext';
    try {
      await _recorder.start(
        RecordConfig(
          encoder: isWindows ? AudioEncoder.wav : AudioEncoder.aacLc,
          numChannels: 1,
        ),
        path: path,
      );
    } catch (e) {
      if (mounted) showToast(context, '录音启动失败：$e');
      return;
    }
    _recordStart = DateTime.now();
    _recordSeconds = 0;
    _cancelArmed = false;
    setState(() => _recording = true);
    _recordTimer?.cancel();
    _recordTimer = Timer.periodic(const Duration(seconds: 1), (_) {
      if (!mounted) return;
      setState(() => _recordSeconds++);
      if (_recordSeconds >= 60) _finishRecording(send: true);
    });
  }

  Future<void> _finishRecording({required bool send}) async {
    if (!_recording) return;
    _recordTimer?.cancel();
    final seconds =
        DateTime.now()
            .difference(_recordStart ?? DateTime.now())
            .inMilliseconds /
        1000;
    setState(() {
      _recording = false;
      _cancelArmed = false;
    });
    String? path;
    try {
      path = await _recorder.stop();
    } catch (_) {}
    if (!send || path == null) {
      if (path != null) {
        try {
          await File(path).delete();
        } catch (_) {}
      }
      return;
    }
    if (seconds < 0.8) {
      if (mounted) showToast(context, '说话时间太短');
      try {
        await File(path).delete();
      } catch (_) {}
      return;
    }
    final file = File(path);
    final bytes = await file.readAsBytes();
    final name = path.split(Platform.pathSeparator).last;
    await _sendMediaFile(
      bytes: bytes,
      fileName: name,
      type: 'voice',
      duration: double.parse(seconds.toStringAsFixed(1)),
    );
    try {
      await file.delete();
    } catch (_) {}
  }

  // -------------------------------------------------------------- 长按菜单

  void _showMessageMenu(Message m) {
    if (m.recalled) return;
    showModalBottomSheet<void>(
      context: context,
      builder: (sheetContext) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (m.type == 'text')
              ListTile(
                leading: const Icon(Icons.copy_outlined),
                title: const Text('复制'),
                onTap: () async {
                  Navigator.pop(sheetContext);
                  await Clipboard.setData(ClipboardData(text: m.content));
                  if (mounted) showToast(context, '已复制');
                },
              ),
            ListTile(
              leading: const Icon(Icons.format_quote_outlined),
              title: const Text('引用回复'),
              onTap: () {
                Navigator.pop(sheetContext);
                setState(() => _quoteTarget = m);
              },
            ),
            if (m.mine)
              ListTile(
                leading: const Icon(Icons.undo_outlined),
                title: const Text('撤回'),
                onTap: () async {
                  Navigator.pop(sheetContext);
                  try {
                    await state.api!.recallMessage(m.id);
                    final i = _messages.indexWhere((x) => x.id == m.id);
                    if (i >= 0 && mounted) {
                      setState(
                        () => _messages[i] = _messages[i].copyWith(
                          recalled: true,
                        ),
                      );
                    }
                    unawaited(state.refreshAll());
                  } on ApiException catch (e) {
                    if (mounted) showToast(context, '撤回失败：${e.message}');
                  }
                },
              ),
            ListTile(
              leading: const Icon(Icons.delete_outline, color: TmColors.danger),
              title: const Text('删除', style: TextStyle(color: TmColors.danger)),
              onTap: () async {
                Navigator.pop(sheetContext);
                try {
                  await state.api!.deleteMessage(m.id);
                  if (mounted) {
                    setState(() => _messages.removeWhere((x) => x.id == m.id));
                  }
                  unawaited(state.refreshAll());
                } on ApiException catch (e) {
                  if (mounted) showToast(context, '删除失败：${e.message}');
                }
              },
            ),
          ],
        ),
      ),
    );
  }

  // -------------------------------------------------------------- UI

  String _subtitle(User? p) {
    if (isGroup) {
      final g = group;
      if (g == null) return '';
      final online = _members.where((m) => m.user.online).length;
      return online > 0
          ? '${g.memberCount} 人 · $online 人在线'
          : '${g.memberCount} 人';
    }
    if (p == null) return '';
    if (state.isTyping(widget.peerId!)) return '对方正在输入…';
    if (p.online) return '在线';
    return formatLastSeen(p.lastSeen);
  }

  String get _title {
    if (isGroup) return group?.title ?? '群聊';
    return peer?.displayName ?? '聊天';
  }

  Future<void> _openGroupSettings() async {
    final result = await Navigator.of(context).push<String>(
      MaterialPageRoute(
        builder: (_) =>
            GroupSettingsPage(state: state, groupId: widget.groupId!),
      ),
    );
    if (!mounted) return;
    if (result == 'left' && widget.showBack) {
      Navigator.of(context).maybePop();
    } else {
      setState(() {}); // 群名/公告/成员可能变了
    }
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: state,
      builder: (context, _) {
        final p = peer;
        return Scaffold(
          appBar: AppBar(
            automaticallyImplyLeading: widget.showBack,
            title: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(
                  _title,
                  style: const TextStyle(
                    fontSize: 16.5,
                    fontWeight: FontWeight.w600,
                  ),
                ),
                Text(
                  _subtitle(p),
                  style: TextStyle(
                    fontSize: 12,
                    color:
                        (!isGroup && state.isTyping(widget.peerId!)) ||
                            (p?.online ?? false)
                        ? TmColors.greenDark
                        : TmColors.muted,
                    fontWeight: FontWeight.normal,
                  ),
                ),
              ],
            ),
            actions: [
              if (isGroup)
                IconButton(
                  icon: const Icon(Icons.more_horiz),
                  tooltip: '群设置',
                  onPressed: _openGroupSettings,
                ),
              if (!state.sseConnected)
                const Padding(
                  padding: EdgeInsets.only(right: 14),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Icon(
                        Icons.cloud_off_outlined,
                        size: 18,
                        color: TmColors.muted,
                      ),
                      SizedBox(width: 4),
                      Text(
                        '重连中',
                        style: TextStyle(fontSize: 12.5, color: TmColors.muted),
                      ),
                    ],
                  ),
                ),
            ],
          ),
          body: Column(
            children: [
              if (_uploading)
                LinearProgressIndicator(
                  value: _uploadProgress > 0 ? _uploadProgress : null,
                  color: Theme.of(context).colorScheme.primary,
                  backgroundColor: tmSoftOf(
                    Theme.of(context).colorScheme.primary,
                  ),
                ),
              if (isGroup && (group?.announcement.isNotEmpty ?? false))
                _buildGroupAnnouncementBar(),
              Expanded(child: _buildMessageList(p)),
              if (_mentionQuery != null) _buildMentionPicker(),
              if (_quoteTarget != null) _buildQuoteBar(),
              _buildInputBar(),
              if (_panel == 'emoji') _buildEmojiPanel(),
              if (_panel == 'more') _buildMorePanel(),
            ],
          ),
        );
      },
    );
  }

  Widget _buildMessageList(User? p) {
    if (_loading) return const Center(child: CircularProgressIndicator());
    if (_error != null) {
      return EmptyState(
        icon: Icons.cloud_off_outlined,
        title: '消息加载失败',
        subtitle: _error,
      );
    }
    if (!isGroup && p == null) {
      return const EmptyState(icon: Icons.person_off_outlined, title: '用户不存在');
    }
    if (isGroup && group == null) {
      return const EmptyState(
        icon: Icons.group_off_outlined,
        title: '群聊不存在',
        subtitle: '可能已被解散或你已被移出',
      );
    }
    if (_messages.isEmpty) {
      return EmptyState(
        icon: Icons.chat_bubble_outline,
        title: '还没有消息',
        subtitle: isGroup ? '在群里说点什么吧' : '打个招呼吧',
      );
    }
    // reverse 列表：index 0 = 最新，天然贴底；上拉加载更早不跳动
    final reversed = _messages.reversed.toList();
    return ListView.builder(
      controller: _scroll,
      reverse: true,
      padding: const EdgeInsets.symmetric(vertical: 10),
      itemCount: reversed.length + (_hasMore ? 1 : 0),
      itemBuilder: (context, index) {
        if (index == reversed.length) {
          return const Padding(
            padding: EdgeInsets.all(14),
            child: Center(
              child: SizedBox(
                width: 20,
                height: 20,
                child: CircularProgressIndicator(strokeWidth: 2),
              ),
            ),
          );
        }
        final m = reversed[index];
        // 时间分隔：与上一条（更早一条）间隔超过 5 分钟时显示
        final olderIndex = _messages.indexOf(m) - 1;
        final showTime =
            olderIndex < 0 ||
            (m.createdAt != null &&
                _messages[olderIndex].createdAt != null &&
                m.createdAt!
                        .difference(_messages[olderIndex].createdAt!)
                        .inMinutes >=
                    5);
        return Column(
          children: [
            if (showTime)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 8),
                child: Text(
                  formatChatTime(m.createdAt),
                  style: const TextStyle(fontSize: 12, color: TmColors.muted),
                ),
              ),
            MessageBubble(
              state: state,
              message: m,
              peer: _senderUser(m, p),
              showSenderName: isGroup,
              readLabel: _readLabel(m),
              highlighted: m.id == _highlightId,
              onLongPress: () => _showMessageMenu(m),
            ),
          ],
        );
      },
    );
  }

  /// 气泡头像用的发送者：群聊从成员列表找，找不到用昵称兜底构造。
  User _senderUser(Message m, User? p) {
    if (m.mine) return state.me!;
    if (!isGroup) return p!;
    final member = group?.memberOf(m.senderId);
    if (member != null) return member.user;
    return User(
      id: m.senderId,
      username: '',
      nickname: m.senderNickname ?? '群成员',
      avatar: m.senderAvatar,
    );
  }

  /// 自己消息的已读标签：单聊 已读/未读，群聊 x人已读/未读。
  String? _readLabel(Message m) {
    if (!m.mine || m.recalled) return null;
    if (isGroup) {
      final count = m.readCount;
      if (count == null) return null;
      return count > 0 ? '$count人已读' : '未读';
    }
    return m.readAt != null ? '已读' : '未读';
  }

  Widget _buildGroupAnnouncementBar() {
    final text = group!.announcement;
    return Material(
      color: tmSoftOf(Theme.of(context).colorScheme.primary),
      child: InkWell(
        onTap: () => showDialog<void>(
          context: context,
          builder: (dialogContext) => AlertDialog(
            title: const Row(
              children: [
                Icon(Icons.campaign_outlined),
                SizedBox(width: 8),
                Text('群公告'),
              ],
            ),
            content: SingleChildScrollView(child: SelectableText(text)),
            actions: [
              FilledButton(
                onPressed: () => Navigator.pop(dialogContext),
                style: FilledButton.styleFrom(
                  minimumSize: const Size(88, 44),
                ),
                child: const Text('知道了'),
              ),
            ],
          ),
        ),
        child: Padding(
          padding: const EdgeInsets.fromLTRB(14, 8, 14, 8),
          child: Row(
            children: [
              Icon(
                Icons.campaign_outlined,
                size: 18,
                color: Theme.of(context).colorScheme.primary,
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  '群公告：$text',
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(fontSize: 13, color: TmColors.text),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  /// @成员选择列表（输入框上方）。
  Widget _buildMentionPicker() {
    final query = _mentionQuery ?? '';
    final candidates = _members
        .where((m) => m.id != state.me?.id)
        .where(
          (m) =>
              query.isEmpty ||
              m.displayName.contains(query) ||
              m.user.username.contains(query),
        )
        .take(8)
        .toList();
    if (candidates.isEmpty) return const SizedBox.shrink();
    return Container(
      color: Colors.white,
      constraints: const BoxConstraints(maxHeight: 260),
      child: ListView.builder(
        shrinkWrap: true,
        itemCount: candidates.length,
        itemBuilder: (_, i) {
          final m = candidates[i];
          return ListTile(
            dense: true,
            leading: TmAvatar(
              user: m.user,
              size: 36,
              imageUrl: state.mediaUrl(m.user.avatar),
              headers: state.mediaHeaders,
            ),
            title: Text(m.displayName),
            subtitle: Text('@${m.user.username}'),
            onTap: () => _insertMention(m),
          );
        },
      ),
    );
  }

  void _insertMention(GroupMember member) {
    final text = _input.text;
    final sel = _input.selection;
    final cursor = sel.isValid ? sel.end : text.length;
    // 把光标前未完成的「@片段」替换成「@昵称 」
    final before = text.substring(0, cursor);
    final atIndex = before.lastIndexOf('@');
    final replaced = atIndex >= 0
        ? '${before.substring(0, atIndex)}@${member.displayName} '
        : '$before@${member.displayName} ';
    final newText = replaced + text.substring(cursor);
    _mentionNames[member.id] = member.displayName;
    _input.value = TextEditingValue(
      text: newText,
      selection: TextSelection.collapsed(offset: replaced.length),
    );
    setState(() => _mentionQuery = null);
  }

  Widget _buildQuoteBar() {
    final q = _quoteTarget!;
    return Container(
      color: Colors.white,
      padding: const EdgeInsets.fromLTRB(16, 8, 8, 0),
      child: Row(
        children: [
          Expanded(
            child: Text(
              '引用：${q.previewText}',
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(fontSize: 13, color: TmColors.text2),
            ),
          ),
          IconButton(
            icon: const Icon(Icons.close, size: 18),
            onPressed: () => setState(() => _quoteTarget = null),
          ),
        ],
      ),
    );
  }

  void _onInputChanged(String value) {
    if (!isGroup) {
      final now = DateTime.now();
      if (now.difference(_lastTypingSent).inSeconds >= 2) {
        _lastTypingSent = now;
        unawaited(state.api!.typing(widget.peerId!));
      }
    } else {
      // 检测光标前未完成的 @片段，弹出成员选择
      final sel = _input.selection;
      final cursor = sel.isValid ? sel.end : value.length;
      final before = value.substring(0, cursor.clamp(0, value.length));
      final match = RegExp(r'@([^@\s]*)$').firstMatch(before);
      _mentionQuery = match?.group(1);
    }
    setState(() {}); // 刷新发送按钮显隐 / @列表
  }

  Widget _buildInputBar() {
    final isDesktop =
        Platform.isWindows || Platform.isMacOS || Platform.isLinux;
    return Container(
      color: const Color(0xFFF7F7F7),
      padding: const EdgeInsets.fromLTRB(6, 6, 6, 6),
      child: SafeArea(
        top: false,
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.end,
          children: [
            IconButton(
              icon: Icon(
                _voiceMode ? Icons.keyboard_outlined : Icons.mic_outlined,
              ),
              onPressed: () => setState(() {
                _voiceMode = !_voiceMode;
                _panel = 'none';
              }),
            ),
            Expanded(
              child: _voiceMode
                  ? _buildTalkButton(isDesktop)
                  : TextField(
                      controller: _input,
                      minLines: 1,
                      maxLines: 5,
                      textInputAction: TextInputAction.newline,
                      onChanged: _onInputChanged,
                      onSubmitted: (_) {
                        if (isDesktop) _sendText();
                      },
                      decoration: InputDecoration(
                        hintText: isDesktop ? '输入消息，Enter 发送' : '输入消息',
                        filled: true,
                        fillColor: Colors.white,
                        contentPadding: const EdgeInsets.symmetric(
                          horizontal: 14,
                          vertical: 10,
                        ),
                        border: OutlineInputBorder(
                          borderRadius: BorderRadius.circular(8),
                          borderSide: BorderSide.none,
                        ),
                        enabledBorder: OutlineInputBorder(
                          borderRadius: BorderRadius.circular(8),
                          borderSide: BorderSide.none,
                        ),
                        focusedBorder: OutlineInputBorder(
                          borderRadius: BorderRadius.circular(8),
                          borderSide: BorderSide.none,
                        ),
                      ),
                    ),
            ),
            IconButton(
              icon: const Icon(Icons.emoji_emotions_outlined),
              onPressed: () => setState(() {
                _panel = _panel == 'emoji' ? 'none' : 'emoji';
                _voiceMode = false;
              }),
            ),
            if (!_voiceMode && _input.text.trim().isNotEmpty)
              Padding(
                padding: const EdgeInsets.only(bottom: 2),
                child: FilledButton(
                  onPressed: _sendText,
                  style: FilledButton.styleFrom(
                    minimumSize: const Size(64, 40),
                    padding: const EdgeInsets.symmetric(horizontal: 14),
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(8),
                    ),
                  ),
                  child: const Text('发送', style: TextStyle(fontSize: 15)),
                ),
              )
            else
              IconButton(
                icon: const Icon(Icons.add_circle_outline),
                onPressed: () => setState(() {
                  _panel = _panel == 'more' ? 'none' : 'more';
                }),
              ),
          ],
        ),
      ),
    );
  }

  Widget _buildTalkButton(bool isDesktop) {
    final label = _recording
        ? (_cancelArmed
              ? '松开手指，取消发送'
              : '正在录音 $_recordSeconds″ ${isDesktop ? '（再点一次发送）' : '（上滑取消）'}')
        : (isDesktop ? '点击开始录音' : '按住 说话');
    final button = Container(
      height: 44,
      alignment: Alignment.center,
      decoration: BoxDecoration(
        color: _recording
            ? (_cancelArmed ? const Color(0xFFF6D7D8) : const Color(0xFFD9DDE1))
            : Colors.white,
        borderRadius: BorderRadius.circular(8),
      ),
      child: Text(
        label,
        style: TextStyle(
          fontSize: 15,
          color: _cancelArmed ? TmColors.danger : TmColors.text,
          fontWeight: FontWeight.w600,
        ),
      ),
    );
    if (isDesktop) {
      // 桌面端鼠标：点击开始 / 再点发送，录音中显示取消按钮
      return Row(
        children: [
          Expanded(
            child: GestureDetector(
              onTap: () =>
                  _recording ? _finishRecording(send: true) : _startRecording(),
              child: button,
            ),
          ),
          if (_recording)
            IconButton(
              icon: const Icon(Icons.close, color: TmColors.danger),
              tooltip: '取消录音',
              onPressed: () => _finishRecording(send: false),
            ),
        ],
      );
    }
    // 移动端：按住录音，上滑取消，松开发送
    return GestureDetector(
      onLongPressStart: (_) => _startRecording(),
      onLongPressMoveUpdate: (d) {
        final armed = d.localOffsetFromOrigin.dy < -60;
        if (armed != _cancelArmed) setState(() => _cancelArmed = armed);
      },
      onLongPressEnd: (_) => _finishRecording(send: !_cancelArmed),
      onLongPressCancel: () => _finishRecording(send: false),
      child: button,
    );
  }

  Widget _buildEmojiPanel() {
    final list = _emojis.split(' ');
    return Container(
      color: const Color(0xFFF7F7F7),
      height: 220,
      child: GridView.builder(
        padding: const EdgeInsets.all(12),
        gridDelegate: const SliverGridDelegateWithMaxCrossAxisExtent(
          maxCrossAxisExtent: 52,
          mainAxisSpacing: 4,
          crossAxisSpacing: 4,
        ),
        itemCount: list.length,
        itemBuilder: (_, i) => InkWell(
          borderRadius: BorderRadius.circular(8),
          onTap: () {
            final text = _input.text;
            final sel = _input.selection;
            final start = sel.isValid ? sel.start : text.length;
            final end = sel.isValid ? sel.end : text.length;
            _input.value = TextEditingValue(
              text: text.replaceRange(start, end, list[i]),
              selection: TextSelection.collapsed(
                offset: start + list[i].length,
              ),
            );
            _onInputChanged(_input.text);
          },
          child: Center(
            child: Text(list[i], style: const TextStyle(fontSize: 26)),
          ),
        ),
      ),
    );
  }

  Widget _buildMorePanel() {
    final isMobile = Platform.isAndroid || Platform.isIOS;
    final items = <(IconData, String, VoidCallback)>[
      (Icons.photo_outlined, '相册', () => _pickImage(ImageSource.gallery)),
      if (isMobile)
        (Icons.camera_alt_outlined, '拍摄', () => _pickImage(ImageSource.camera)),
      (Icons.videocam_outlined, '视频', _pickVideo),
      (Icons.folder_outlined, '文件', _pickFile),
    ];
    return Container(
      color: const Color(0xFFF7F7F7),
      padding: const EdgeInsets.fromLTRB(20, 18, 20, 26),
      child: Row(
        children: [
          for (final (icon, label, action) in items)
            Padding(
              padding: const EdgeInsets.only(right: 26),
              child: InkWell(
                borderRadius: BorderRadius.circular(14),
                onTap: () {
                  setState(() => _panel = 'none');
                  action();
                },
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Container(
                      width: 58,
                      height: 58,
                      decoration: BoxDecoration(
                        color: Colors.white,
                        borderRadius: BorderRadius.circular(14),
                      ),
                      child: Icon(icon, size: 28, color: TmColors.text2),
                    ),
                    const SizedBox(height: 7),
                    Text(
                      label,
                      style: const TextStyle(
                        fontSize: 12.5,
                        color: TmColors.text2,
                      ),
                    ),
                  ],
                ),
              ),
            ),
        ],
      ),
    );
  }
}
