/**
 * Remote channel policy.
 *
 * channel -> 'allow' | 'deny' | 'download' | 'upload'
 *
 * - deny:     never exposed to remote clients (desktop-only or dangerous)
 * - download: remote clients receive { filename, mime, content } via invoke
 *             and the browser bridge turns it into a file download
 * - upload:   remote clients send file text through invoke (size-capped)
 * - allow:    plain data handlers, exposed as-is
 *
 * Everything NOT classified here is refused by the dispatcher (generic error).
 * The test in tests/remote-policy.test.ts FAILS if a registered channel is
 * missing from this table, so a new channel can never be exposed by accident.
 */
export type ChannelClass = 'allow' | 'deny' | 'download' | 'upload';

/** Step 5 (extension installer) channels must stay denied from day one,
 *  even before they are registered. Remote clients can never install,
 *  remove, update or fetch extensions. */
const DENY_PREFIXES: string[] = [
  'extensions:install',
  'extensions:remove',
  'extensions:update',
  'extensions:download',
  'extensions:fetch',
  'extensions:import'
];

export const POLICY: Record<string, ChannelClass> = {
  // --- desktop-only / dangerous: deny ---
  'app:open-logs-dir': 'deny', // open-folder handler
  'storage:openFolder': 'deny', // open-folder handler
  'window:set-icon': 'deny', // window icon
  'window:set-tray-icon': 'deny', // tray
  'tray:status': 'deny', // tray availability (desktop-only UI info)
  'openExternal': 'deny', // shell-style handler
  'backup:import:pick': 'deny', // native file dialog; remote uses the upload flow
  'remote:status': 'deny', // Settings > Remote access is desktop-only
  'remote:pairing': 'deny',
  'remote:pairing-start': 'deny',
  'remote:devices': 'deny',
  'remote:device-revoke': 'deny',
  'remote:devices-revoke-all': 'deny',
  'remote:addresses': 'deny',
  // the AniList write path. Agreeing with AniList opens the
  // system browser and listens on a local port - both belong to the machine
  // Sakuga runs on - and writing someone else's list is the only "send it"
  // action on this path, so a phone gets the plan (below, allowed) and a
  // page reason instead of these two.
  'anilist:connect': 'deny',
  'anilist:write': 'deny',
  'remote:qr': 'deny',
  'remote:overview': 'deny', // desktop-only combined panel poll
  // probes this machine's network + tailscale state; never callable
  // by a paired phone (the generic deny error), even though the method name is
  // shared through bridge-channels for preload/bridge parity.
  'remote:selftest': 'deny',
  // the "Ad-free playback" Settings section is desktop only.
  'resolver:failures': 'deny',
  // the embed view "Try again" clears one server's failure
  // memory on desktop AND phone (symmetric with the already-allowed
  // resolver:mark-failure write).
  'resolver:clear-failure': 'allow',
  'resolver:attempts': 'deny',

  // --- downloads (client gets { filename, mime, content }) ---
  'diagnostics:save-report': 'download',
  'mal:export': 'download',
  'backup:export': 'download',

  // --- uploads (client sends file text, capped) ---
  'backup:import:apply': 'upload',

  // --- plain data handlers: allow ---
  'adblock:status': 'allow',
  'adblock:update': 'allow',
  // the identity surface. Reading and confirming which
  // sources carry a title is the same kind of call the Browse search already
  // is (ids in, data out), and title-keyed progress is the same shape as the
  // per-source progress channels. Nothing here is desktop-only, and none of it
  // returns a file.
  'anime:aliases:get': 'allow',
  'anime:alias:confirm': 'allow',
  'anime:sources:find': 'allow',
  'title:detail': 'allow', // the title page's own metadata (no file, no token)
  'title:progress:get': 'allow',
  'title:progress:save': 'allow',
  'title:progress:clear': 'allow',
  'library:add:title': 'allow',
  'anime:details': 'allow',
  'anime:episodes': 'allow',
  'anime:servers': 'allow',
  'anime:stream': 'allow',
  // ids-only write to the 6 h failure memory (no URLs).
  'resolver:mark-failure': 'allow',
  // per-server ad-free override + one-server failure read.
  // The embed player control uses these on desktop AND phone; ids only.
  'resolver:override-get': 'allow',
  'resolver:override-set': 'allow',
  'resolver:failure': 'allow',
  'app:info': 'allow',
  'app:readme': 'allow',
  'bookshelves:create': 'allow',
  'bookshelves:delete': 'allow',
  'bookshelves:list': 'allow',
  'bookshelves:rename': 'allow',
  'bookshelves:reorder': 'allow',
  'shelves:auto:set': 'allow',
  // downloads: phones queue, manage and delete; folders need the computer
  'downloads:list': 'allow',
  'downloads:for': 'allow',
  'downloads:add': 'allow',
  'downloads:job': 'allow',
  'downloads:all': 'allow',
  'downloads:switch': 'allow',
  'downloads:delete': 'allow',
  'downloads:folders:pick': 'deny',
  'downloads:folders:set': 'allow',
  'downloads:settings': 'allow',
  'downloads:rescan': 'allow',
  'downloads:rule:get': 'allow',
  'downloads:rule:set': 'allow',
  'downloads:rule:remove': 'allow',
  'downloads:auto:pause': 'allow',
  'offline:sync': 'allow',
  // updating the computer's app is done on the computer
  'update:status': 'deny',
  // the phone remote: phones read the computer's player and send commands;
  // only the computer's own player publishes its state
  'player:state': 'deny',
  // extension repositories: installing code is for the computer only
  'repos:state': 'deny',
  'repos:refresh': 'deny',
  'repos:add': 'deny',
  'repos:remove': 'deny',
  'repos:preview': 'deny',
  'repos:install': 'deny',
  'repos:settings': 'deny',
  'player:state:get': 'allow',
  'title:forRow': 'allow',
  'anime:filler': 'allow',
  'player:remote': 'allow',
  'player:playOnComputer': 'allow',
  'update:check': 'deny',
  'update:download': 'deny',
  'update:install': 'deny',
  'browse:latest': 'allow',
  'browse:search': 'allow',
  // the cross-source search (the fallback for titles nothing
  // matched, and "also available on"). Same kind of call as the grid: ids in,
  // rows out, no file and no token.
  'sources:search': 'allow',
  'cache:clear': 'allow',
  // manga reading and library, the same class as the anime ones.
  'manga:sources': 'allow',
  'manga:search': 'allow',
  'manga:latest': 'allow',
  'manga:details': 'allow',
  'manga:chapters': 'allow',
  'manga:pages': 'allow',
  'manga:library:get': 'allow',
  'manga:library:add': 'allow',
  'manga:find': 'allow',
  'manga:title:progress': 'allow',
  'manga:progress:save': 'allow',
  'manga:chapter:read': 'allow',
  'manga:cache:info': 'allow',
  'manga:cache:clear': 'allow',
  'covers:clear': 'allow',
  'covers:info': 'allow',
  'covers:url': 'allow',
  'diagnostics:clear-logs': 'allow',
  'diagnostics:logs': 'allow',
  'diagnostics:network-checks': 'allow',
  'diagnostics:snapshot': 'allow',
  'embed:guard:stats': 'allow',
  'embed:protection': 'allow',
  'embed:setCurrent': 'allow',
  'extensions:health': 'allow',
  'extensions:list': 'allow',
  'extensions:setEnabled': 'allow',
  'extensions:test': 'allow',
  'history:clear': 'allow',
  'history:list': 'allow',
  'library:add': 'allow',
  'library:fields:update': 'allow',
  'library:get': 'allow',
  'library:kickRefresh': 'allow',
  'library:list': 'allow',
  'library:remove': 'allow',
  'library:setBookshelves': 'allow',
  'library:setStatus': 'allow',
  'library:continue:hide': 'allow',
  'library:tag:add': 'allow',
  'library:tag:remove': 'allow',
  'library:tags:list': 'allow',
  'logo:svg': 'allow',
  'mal:confirm': 'allow',
  'mal:discover:genreAnime': 'allow',
  'mal:discover:genres': 'allow',
  'mal:discover:random': 'allow',
  'mal:discover:schedule': 'allow',
  'mal:discover:top': 'allow',
  'mal:getById': 'allow',
  'mal:match': 'allow',
  // A read-only summary of what an AniList write WOULD send. The write itself
  // is denied above; seeing the plan changes nothing anywhere.
  'anilist:plan': 'allow',
  // whether AniList is set up / connected (never the token)
  'anilist:status': 'allow',
  'mal:matchCancel': 'allow',
  'mal:recommendations': 'allow',
  'mal:relations': 'allow',
  'mal:reviewList': 'allow',
  'mal:search': 'allow',
  'mal:seasonNow': 'allow',
  'mal:skip': 'allow',
  'mal:test': 'allow',
  // Desktop-only: poking the AniList endpoint is a host diagnostic, not
  // something a paired phone should be able to trigger.
  'mal:testAnilist': 'deny',
  'mal:trailer': 'allow',
  'mal:unskip': 'allow',
  'opening:clear': 'allow',
  'opening:get': 'allow',
  'skip:times': 'allow',
  'opening:set': 'allow',
  'play:lastGoodGet': 'allow',
  'play:lastGoodSet': 'allow',
  'progress:clear': 'allow',
  'progress:get': 'allow',
  'progress:markUpTo': 'allow',
  'progress:save': 'allow',
  'progress:setWatched': 'allow',
  // the Search section's Tags values (the provider's own tag
  // names, for a phone's Search section too). Plain data out; no token, no
  // file, nothing desktop-only about it.
  'search:tag-values': 'allow',
  'search:link-sources': 'allow',
  'anilist:autosync:status': 'allow',
  'anilist:import': 'allow',
  'searches:clear': 'allow',
  'searches:list': 'allow',
  'searches:record': 'allow',
  'searches:remove': 'allow',
  'server-protection:set': 'allow',
  'server-protection:remote:list': 'allow',
  'servers:priority': 'allow',
  'servers:priority:set': 'allow',
  // phones cancel an in-flight ad-free resolve (ids only).
  'stream:cancel': 'allow',
  'settings:get': 'allow',
  'settings:save': 'allow',
  'stats:get': 'allow',
  'storage:clearBackups': 'allow',
  'storage:clearLogs': 'allow',
  'storage:info': 'allow'
};

/**
 * Classify a channel. deny-prefixes win (Step 5 installer channels stay
 * denied even before registration); otherwise the explicit table; otherwise
 * undefined = unclassified = refused by the dispatcher.
 */
export function classify(channel: string): ChannelClass | undefined {
  for (const p of DENY_PREFIXES) {
    if (channel.startsWith(p)) return 'deny';
  }
  return POLICY[channel];
}
