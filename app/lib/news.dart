import 'package:material_ui/material_ui.dart';

import 'confirmation.dart';
import 'core.dart';
import 'scope.dart';
import 'sentences.dart';
import 'words.dart';

/// What a screen tells after something was done, until the person dismisses it. The app keeps
/// it, so that going to another screen does not lose it.
@immutable
class News {
  const News(this.words, {this.kind = NoticeKind.good, this.path})
    : refused = null;
  const News.refused(Refused this.refused)
    : words = null,
      kind = NoticeKind.problem,
      path = null;

  final Words? words;
  final NoticeKind kind;
  final String? path;
  final Refused? refused;
}

/// The news of an answer: [done] when it was done, or why it was not.
News? newsOf(Answer? answer, [Words? done]) => switch (answer) {
  Done() when done != null => News(done),
  final Refused refused => News.refused(refused),
  _ => null,
};

/// Unlocks the vault, once the person confirms it on its page. Call it as [confirmed].
///
/// [then] is what the person asked for, and could not have while the vault was locked.
Future<News?> unlocked(BuildContext context, {VoidCallback? then}) async {
  final answer = await confirmed(context, 'vault.unlock');
  if (answer is Done) then?.call();
  return switch (answer) {
    Done(result: {'older': true}) => const News(
      Say.older,
      kind: NoticeKind.warning,
    ),
    _ => newsOf(answer),
  };
}

/// The news on a screen, until the person dismisses it.
class NewsNotice extends StatefulWidget {
  NewsNotice(this.news, {required this.dismiss}) : super(key: ObjectKey(news));

  final News news;
  final VoidCallback dismiss;

  @override
  State<NewsNotice> createState() => _NewsNoticeState();
}

class _NewsNoticeState extends State<NewsNotice> {
  @override
  void initState() {
    super.initState();
    // What was done may have been further down.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) Scrollable.maybeOf(context)?.position.jumpTo(0);
    });
  }

  @override
  Widget build(BuildContext context) {
    final news = widget.news;
    final actions = [
      OutlinedButton(
        onPressed: widget.dismiss,
        child: Text(context.say(Say.dismiss)),
      ),
    ];
    if (news.refused case final refused?) {
      return problemNotice(
        context,
        Scope.of(context).sentences.ofAnswer(refused.code),
        message: refused.message,
        actions: actions,
      );
    }
    return Notice(
      context.say(news.words!),
      kind: news.kind,
      selectable: news.path,
      actions: actions,
    );
  }
}
