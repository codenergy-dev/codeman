/// Reports of invented organizations, in the form of `doctor.check`. A test compares each finding
/// with the catalogue, so none has a check, a code or a status that `doctor` cannot give. The walk
/// of `app/accessibility/` uses them too, so nothing of `flutter_test` may be here.
library;

typedef Json = Map<String, Object?>;

/// Of today, since the app names the day of any other.
final checkedAt = DateTime.now().copyWith(hour: 14, minute: 5, second: 0);

Json finding(String check, String code, [String status = 'good', Json? more]) =>
    {'check': check, 'code': code, 'status': status, ...?more};

Json untrusted(String text) => {'untrusted': text};
List<Json> untrustedAll(Iterable<String> all) => [
  for (final one in all) untrusted(one),
];

Json result(List<Json> findings, List<Json> organizations) => {
  'checked': checkedAt.toUtc().toIso8601String(),
  'report': {
    'counts': <String, Object?>{},
    'findings': findings,
    'organizations': organizations,
  },
};

const _commit = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

/// The findings of a repository where all is right, but [instead], which take the place of the
/// ones of the same check.
Json repository(String name, [List<Json> instead = const []]) {
  final right = [
    finding('workflow.files', 'present'),
    finding('workflow.select', 'calls-codeman'),
    finding('workflow.pin', 'commit'),
    finding('workflow.same-commit', 'same'),
    finding('workflow.token', 'asked'),
    finding('workflow.pipeline', 'valid'),
    finding('workflow.on-main', 'on-main', 'good', {'commit': _commit}),
    finding('workflow.template', 'same', 'good', {'version': 6, 'expected': 6}),
    finding('secrets.present', 'present', 'good', {
      'names': [
        'CODEMAN_GITHUB_APP_PRIVATE_KEY',
        'CODEMAN_KEY_ENCRYPTION_SECRET',
      ],
    }),
    finding('variables.present', 'present', 'good', {
      'names': ['CODEMAN_GITHUB_APP_CLIENT_ID', 'CODEMAN_FIREBASE_PROJECT'],
    }),
    finding('secrets.provider', 'present', 'good', {
      'names': ['CODEMAN_OPENROUTER_MANAGEMENT_KEY'],
    }),
    finding('variables.provider', 'none-needed'),
    finding('variables.form', 'well-formed'),
    finding('credentials.plan', 'not-affected'),
    finding('settings.organization', 'valid'),
    finding('settings.repository', 'valid'),
    finding('settings.pool', 'valid'),
    finding('settings.model', 'complete'),
    finding('app.installed', 'installed'),
    finding('app.permissions', 'enough'),
  ];
  return {
    'repository': untrusted(name),
    'codeman': true,
    'findings': [
      for (final one in right)
        if (!instead.any((other) => other['check'] == one['check'])) one,
      ...instead,
    ],
  };
}

Json withoutCodeman(String name) => {
  'repository': untrusted(name),
  'codeman': false,
  'findings': <Json>[],
};

Json organization(
  String name,
  List<Json> repositories, {
  List<String> unread = const [],
}) => {
  'organization': untrusted(name),
  'findings': [
    finding('github.repositories', 'listed', 'good', {
      'read': repositories.length + unread.length,
      'total': repositories.length + unread.length,
      'organizations': untrustedAll([name]),
    }),
    if (unread.isNotEmpty)
      finding('github.repositories', 'not-checked', 'cannot-tell', {
        'organizations': untrustedAll([name]),
        'repositories': untrustedAll(unread),
      }),
  ],
  'repositories': repositories,
};

Json onProblem(String check, String code, [Json? more]) =>
    finding(check, code, 'problem', more);

/// What is not of one organization, when all that can be told is right.
List<Json> shared({
  List<Json> instead = const [],
  List<String> organizations = const ['acme-corp'],
  List<String> providers = const ['openrouter'],
}) {
  final about = {'organizations': untrustedAll(organizations)};
  final right = [
    finding('github.organizations', 'listed', 'good', {
      'read': organizations.length,
      'total': organizations.length,
    }),
    finding('backend.database', 'ready', 'good', about),
    finding('backend.rules', 'closed', 'good', about),
    finding('backend.role', 'only-needed', 'good', about),
    finding('backend.provider', 'ready', 'good', about),
    finding('backend.condition', 'admits', 'good', {
      ...about,
      'repositories': untrustedAll(['${organizations.first}/api']),
    }),
    finding('backend.impersonation', 'needs-role', 'cannot-tell', about),
    finding('google.keys', 'only-own'),
    for (final provider in providers) ...[
      finding('provider.key', 'accepted', 'good', {'service': provider}),
      provider == 'openrouter'
          ? finding('provider.credits', 'left', 'good', {'service': provider})
          : finding('provider.credits', 'not-visible', 'cannot-tell', {
              'service': provider,
            }),
    ],
  ];
  return [
    for (final one in right)
      if (!instead.any((other) => other['check'] == one['check'])) one,
    ...instead,
  ];
}

final _notOnMain = onProblem('workflow.on-main', 'not-on-main', {
  'commit': 'b7c1' * 10,
});
final _older = finding('workflow.select', 'older-files', 'warning');

/// One repository, and nothing to fix.
Json oneGood() => result(shared(), [
  organization('acme-corp', [repository('api')]),
]);

/// Five repositories: a problem of one, a warning of another, and one of the database.
Json five() => result(
  shared(
    providers: ['openrouter', 'runpod'],
    instead: [
      finding('backend.rules', 'none', 'warning', {
        'organizations': untrustedAll(['acme-corp']),
      }),
    ],
  ),
  [
    organization('acme-corp', [
      repository('api'),
      repository('billing', [_notOnMain]),
      repository('mobile-app'),
      repository('website', [_older]),
      withoutCodeman('handbook'),
    ]),
  ],
);

/// Three organizations in a pool, with problems that many repositories share.
Json threeOrganizations() {
  final missing = onProblem('secrets.present', 'missing', {
    'names': ['CODEMAN_KEY_ENCRYPTION_SECRET'],
  });
  const all = ['acme-corp', 'acme-labs', 'example-games'];
  Json poolFinding(String check, String code, String status) =>
      finding(check, code, status, {'organizations': untrustedAll(all)});
  return result(
    [
      ...shared(
        organizations: all,
        providers: ['openrouter', 'runpod', 'salad'],
        instead: [
          onProblem('backend.condition', 'refuses-owner', {
            'organizations': untrustedAll(all),
            'repositories': untrustedAll(['example-games/engine']),
          }),
        ],
      ),
      poolFinding('pool.list', 'same', 'good'),
      poolFinding('pool.app', 'same', 'good'),
      poolFinding('pool.backend', 'same', 'good'),
      poolFinding('pool.commit', 'different', 'problem'),
      poolFinding('pool.salad', 'same', 'good'),
      poolFinding('pool.keys', 'not-visible', 'cannot-tell'),
    ],
    [
      organization('acme-corp', [
        for (final name in ['api', 'billing', 'mobile-app', 'website'])
          repository(name),
      ]),
      organization('acme-labs', [
        for (final name in ['notebooks', 'vision', 'speech'])
          repository(name, [missing]),
      ]),
      organization('example-games', [
        repository('engine', [_notOnMain]),
        repository('level-editor'),
        withoutCodeman('art'),
      ]),
    ],
  );
}

/// The most that a run reads, of an organization of two hundred.
Json twoHundred() {
  String name(int at) => 'service-${'$at'.padLeft(3, '0')}';
  return result(shared(), [
    organization(
      'acme-corp',
      [
        for (var at = 1; at <= 100; at += 1)
          at % 13 == 0
              ? repository(name(at), [_notOnMain])
              : at % 25 == 0
              ? withoutCodeman(name(at))
              : at == 60
              ? repository(name(at), [
                  finding('workflow.pipeline', 'elsewhere', 'cannot-tell'),
                ])
              : repository(name(at)),
      ],
      unread: [for (var at = 101; at <= 200; at += 1) name(at)],
    ),
  ]);
}

/// GitHub and OpenRouter only.
Json withoutGoogle() => result(
  [
    for (final one in shared())
      if (!'${one['check']}'.startsWith('backend') &&
          one['check'] != 'google.keys')
        one,
    for (final check in [
      'backend.database',
      'backend.rules',
      'backend.role',
      'backend.provider',
      'backend.condition',
      'backend.impersonation',
      'google.keys',
    ])
      finding(check, 'not-connected', 'cannot-tell'),
  ],
  [
    organization('acme-corp', [repository('api'), repository('billing')]),
  ],
);

/// A key that the vault gave up, with the command that removes it.
Json givenUpKey() => result(
  shared(
    instead: [
      finding('google.keys', 'given-up', 'warning', {
        'total': 1,
        'command':
            "curl -fsSLo /tmp/codeman-setup.sh 'https://raw.githubusercontent.com/codenergy-dev/codeman/${'c' * 40}/src/operator/google-setup.sh' && echo '${'d' * 64}  /tmp/codeman-setup.sh' | sha256sum -c && bash /tmp/codeman-setup.sh remove example-project",
        'source':
            'https://github.com/codenergy-dev/codeman/blob/${'c' * 40}/src/operator/google-setup.sh',
      }),
    ],
  ),
  [
    organization('acme-corp', [repository('api')]),
  ],
);

Json nothingConnected() => result([
  for (final check in [
    'github.organizations',
    'backend.database',
    'google.keys',
  ])
    finding(check, 'not-connected', 'cannot-tell'),
  for (final provider in ['openrouter', 'runpod', 'salad'])
    for (final check in ['provider.key', 'provider.credits'])
      finding(check, 'not-connected', 'cannot-tell', {'service': provider}),
], const []);
