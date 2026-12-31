/** The last migration v1.0.0 shipped. Later ones first run on an upgrade. */
export const LAST_IN_1_0 = 37;

/**
 * An owner's data for the upgrade tests, by the migration that first has
 * somewhere to put it. Every column needs a value other than its default in
 * some row, or the tests could not see a later migration lose it. They fail
 * and name the column when a new one is missing here.
 */
export const ROWS_ADDED_AFTER: Readonly<Record<number, string>> = {
  1: `
    insert into media_roots
      (id, path, path_key, enabled, created_at, updated_at, last_scanned_at)
    values
      ('root', '/media', '/media-key', 1, 11, 12, 13),
      ('other', '/other', '/other-key', 0, 14, 15, null);
    insert into media_items (id, media_root_id, path, path_key, title,
      duration_ms, has_audio, status, probe_error, created_at, updated_at,
      last_seen_at, last_probed_at)
    values
      ('a', 'root', '/media/a.mkv', '/media/a-key', 'A', 1000, 1,
        'available', null, 21, 22, 23, 24),
      ('b', 'root', '/media/b.mkv', '/media/b-key', 'B', null, null,
        'probe_failed', 'Unreadable', 25, 26, 27, 28);`,

  [LAST_IN_1_0]: `
    update media_roots set removed_at = 16 where id = 'other';
    update media_items set has_video = 1 where id = 'a';
    update media_items set removed_at = 29 where id = 'b';

    insert into accounts
      (id, display_name, avatar_id, password_hash, created_at, updated_at)
    values ('account', 'Owner', 'duck', 'password-hash', 31, 32);
    insert into sessions (id, account_id, token_hash, created_at, expires_at)
    values ('session', 'account', 'token-hash', 33, 34);
    update server_settings
      set tmdb_api_key = 'key', programming_timezone = 'Europe/Oslo';

    insert into metadata_matches (media_item_id, state, extra, lookup_error,
      looked_up_at, evidence, matched_duration_ms, lookup_error_kind)
    values
      ('a', 'matched', 0, null, 41, '{"title":"A"}', 1001, null),
      ('b', 'unmatched', 1, 'No answer', 42, '{}', null, 'unreachable');
    insert into metadata_match_candidates
      (media_item_id, position, tmdb_id, title, release_date, poster_path)
    values ('b', 1, 43, 'Candidate', '1991', '/candidate.jpg');
    insert into metadata_provider_refs (media_item_id, provider, external_kind,
      external_id, fetched_at, refresh_error, expired_at, refresh_error_kind)
    values ('a', 'tmdb', 'tv', 44, 45, 'Refused', 46, 'http');
    insert into metadata_corrections (media_item_id, title, series_name,
      season_number, episode_number, release_date)
    values ('a', 'Corrected', 'Corrected series', 47, 48, '1992');
    insert into content_facts (media_item_id, content_type, title, release_date,
      genres, franchise_tmdb_id, franchise_name, description, poster_path,
      series_tmdb_id, series_name, season_number, episode_number,
      last_episode_number, episode_unlisted)
    values ('a', 'episode', 'Fact', '1993-01-02', '["Drama"]', 51, 'Franchise',
      'About A', '/fact.jpg', 52, 'Series', 53, 54, 55, 1);
    insert into tags (id, name, name_key) values ('tag', 'Xmas', 'xmas');
    insert into media_item_tags (media_item_id, tag_id, position)
    values ('a', 'tag', 1);

    insert into media_collections (id, name, created_at, updated_at, criterion,
      maintained_at, maintenance_error, maintenance_incomplete,
      maintenance_mode)
    values
      ('manual', 'Both', 61, 62, null, null, null, null, 'manual'),
      ('automatic', 'Tagged', 63, 64, '{"kind":"tag"}', 65, 'Failed', 1,
        'automatic');
    insert into media_collection_items
      (media_collection_id, media_item_id, position, created_at)
    values ('manual', 'a', 0, 66), ('manual', 'b', 1, 67);
    insert into media_collection_exclusions
      (media_collection_id, media_item_id, created_at)
    values ('automatic', 'b', 68);
    insert into collection_recommendation_decisions
      (criterion_key, decision, media_collection_id, decided_at)
    values ('{"kind":"tag"}', 'accepted', 'automatic', 69);

    insert into channels (id, number, name, enabled, created_at, updated_at)
    values ('channel', '4.1', 'Four', 1, 71, 72);
    insert into channel_schedule_states (channel_id, seed, anchor_time,
      last_generated_through, next_sequence_number, schedule_revision,
      created_at, updated_at, programming_seed, rebuild_count,
      last_rebuild_key, programming_revision)
    values ('channel', 73, 74, 5000, 75, 76, 77, 78, 79, 80, 'rebuild', 81);
    insert into channel_programming_settings (channel_id,
      marathon_chance_percent, marathon_min_ordinary_rounds, created_at,
      updated_at, configuration_revision)
    values ('channel', 82, 83, 84, 85, 86);
    insert into channel_collection_progress (channel_id, media_collection_id,
      playback_mode, last_media_item_id, last_position, next_selection_index,
      reset_sequence_number, updated_at, order_fingerprint, reset_count)
    values
      ('channel', 'manual', 'episode', 'a', 91, 0, 92, 93, 'fingerprint', 94),
      ('channel', 'manual', 'random', null, null, 95, null, 96, null, 97);

    insert into programming_source_assignments (id, channel_id, playback_mode,
      assignment_order, ordinary_kind, ordinary_min, ordinary_max,
      marathon_kind, marathon_min, marathon_max, created_at, updated_at,
      participation, name)
    values ('assignment', 'channel', 'episode', 101, 'airtime_range', 102, 103,
      'airtime_range', 104, 105, 106, 107, 'rule_only', 'Wheel');
    insert into programming_assignment_members (assignment_id, channel_id,
      position, source_kind, media_collection_id, media_item_id, created_at)
    values
      ('assignment', 'channel', 0, 'collection', 'manual', null, 108),
      ('assignment', 'channel', 1, 'media_item', null, 'a', 109);
    insert into programming_rules (id, channel_id, name, behavior, priority,
      rule_order, date_kind, start_date, end_date, start_month_day,
      end_month_day, weekdays, window_start_minute, window_end_minute,
      created_at, updated_at)
    values
      ('once', 'channel', 'Once', 'feature', 2, 111, 'one_off', '2026-01-02',
        '2026-01-03', null, null, 112, 113, 114, 115, 116),
      ('yearly', 'channel', 'Yearly', 'join', 3, 117, 'annual', null, null,
        '12-01', '12-25', null, null, null, 118, 119);
    insert into programming_rule_sources (rule_id, channel_id, assignment_id,
      position, ordinary_kind, ordinary_min, ordinary_max, marathon_mode,
      marathon_kind, marathon_min, marathon_max, created_at)
    values ('once', 'channel', 'assignment', 1, 'airtime_range', 121, 122,
      'replace', 'airtime_range', 123, 124, 125);

    insert into reservations (id, channel_id, starts_at, ends_at, end_kind,
      source_kind, media_collection_id, playback_mode, created_at, updated_at,
      interrupts, request_key)
    values
      ('special', 'channel', 6000, 7000, 'explicit', 'collection', 'manual',
        'release', 131, 132, 1, 'request'),
      ('items', 'channel', 8000, 9000, 'program_derived', 'media_items', null,
        null, 133, 134, 0, null);
    insert into reservation_items (reservation_id, position, media_item_id)
    values ('items', 1, 'a');

    insert into programming_blocks (id, channel_id, assignment_id, source_kind,
      media_collection_id, media_item_id, playback_mode, round_number,
      turn_index, starts_at, resolved_kind, resolved_value, marathon,
      checkpoint, created_at, updated_at, ended_by_edit, winning_rule_id,
      context_key, setting_origins, reservation_id)
    values
      ('block', 'channel', 'assignment', 'collection', 'manual', null,
        'episode', 141, 142, 143, 'airtime', 144, 1, '{"round":1}', 145, 146,
        1, 'once', 'rule:once', '{"ordinary":"rule"}', 'special'),
      ('single', 'channel', 'assignment', 'media_item', null, 'a', null, 147,
        148, 149, null, null, 0, '{}', 150, 151, 0, null, 'default', '{}',
        null);
    insert into schedule_entries (id, channel_id, media_item_id, title,
      starts_at, ends_at, duration_ms, sequence_number, programming_block_id,
      media_collection_id, playback_mode, playback_index, created_at,
      updated_at)
    values ('entry', 'channel', 'a', 'Aired', 161, 1161, 1000, 162, 'block',
      'manual', 'episode', 163, 164, 165);`,

  38: `
    update media_items set video_codec = 'h264', video_profile = 'High',
      video_level = 41, video_width = 720, video_height = 480,
      video_sar_num = 8, video_sar_den = 9, video_pixel_format = 'yuv420p',
      video_frame_rate_num = 30000, video_frame_rate_den = 1001,
      audio_codec = 'aac', audio_channels = 2, audio_sample_rate = 48000,
      audio_channel_layout = 'stereo', subtitle_tracks = '[]',
      probed_file_size = 171, probed_file_modified_at = 172,
      source_facts_version = 173, video_field_order = 'interlaced',
      video_field_order_source = 'detected'
    where id = 'a';`,

  39: `
    insert into channel_broadcast_profiles (channel_id, size_mode, ceiling,
      quality, effort, deinterlace, narrow_aspect, created_at, updated_at)
    values ('channel', 'fixed', 720, 'better', 'high', 'always', 'pillarbox',
      181, 182);`,

  40: `
    insert into media_item_source_hints (media_item_id, interlaced, shape,
      play_safe, created_at, updated_at)
    values ('a', 1, '4:3', 1, 183, 184);`,

  41: `update server_settings set video_encoder = 'software';`,

  42: `update channel_broadcast_profiles set sound = 'surround';`,

  43: `
    insert into saved_probes
      (media_root_id, path_key, source_facts_version, result)
    values ('root', '/media/new-key', 185, '{"durationMs":1}');`,

  44: `
    update server_settings set daily_look = 0;
    insert into deleted_media_files (media_root_id, path_key)
    values ('root', '/media/deleted-key');`,

  45: `
    update media_items set chapters_version = 186 where id = 'a';
    insert into media_chapters (media_item_id, position, start_ms, title)
    values ('a', 1, 500, 'Second half');`,

  46: `
    insert into media_break_scans (media_item_id, state, probed_file_size,
      probed_file_modified_at, rules_version, loudness_lufs, finished_at,
      took_ms, tries, failure_reason, no_breaks)
    values ('a', 'failed', 191, 192, 193, -23.5, 194, 195, 196, 'Stopped', 1);
    insert into media_break_candidates
      (media_item_id, position, instant_ms, black_ms, silence_ms)
    values ('a', 1, 501, 197, 198);
    insert into media_break_requests
      (media_item_id, goes_first, runs_while_paused, requested_at)
    values ('a', 1, 1, 199);`,

  47: `
    update media_break_scans
      set edited_file_size = 201, edited_file_modified_at = 202;
    insert into media_break_edits (media_item_id, instant_ms, action)
    values ('a', 502, 'removed');`,

  48: `
    update server_settings set break_scan_paused = 1;
    update media_break_requests set includes_chapter_marks = 0;`,

  49: `
    update media_items
      set clip_type = 'promo', effective_clip_type = 'bumper'
    where id = 'a';
    insert into media_folder_types (media_root_id, path, path_key, clip_type)
    values ('root', '/media/ads', '/media/ads-key', 'commercial');`,

  50: `
    insert into clip_type_suggestion_decisions (media_item_id, declined_at)
    values ('a', 211);`,

  51: `
    update programming_blocks set purged_programs = 203, purged_ms = 204
    where id = 'block';
    insert into purged_airings (channel_id, media_collection_id, playback_mode,
      content_key, sequence_number, playback_index)
    values ('channel', 'manual', 'episode', '["tmdb:52",53,55]', 205, 206);`,

  52: `
    insert into channel_bucket_members (channel_id, bucket, position,
      source_kind, media_collection_id, media_item_id, start_minute,
      end_minute, created_at)
    values
      ('channel', 'commercial', 0, 'collection', 'manual', null, 1320, 240,
        221),
      ('channel', 'commercial', 1, 'media_item', null, 'a', null, null, 222);`,

  53: `update media_items set bumper_direction = 'in' where id = 'a';`,

  54: `
    insert into channel_break_settings (channel_id, clock_alignment,
      commercials_air, ads_in_shows, ads_in_movies, movie_breaks,
      longest_break_minutes, created_at, updated_at)
    values ('channel', 'never', 'between_shows_only', 'normal', 'heavy',
      'before_and_after_only', 7, 231, 232);`,

  55: `
    update media_items set loudness_lufs = -23.5, loudness_measured_at = 241,
      loudness_file_size = 242, loudness_file_modified_at = 243,
      loudness_tries = 1
    where id = 'a';`,

  56: `
    update schedule_entries
      set ends_at = 1206, last_break_media_item_ids = '["b"]'
    where id = 'entry';
    insert into schedule_entry_breaks (schedule_entry_id, position, offset_ms)
    values ('entry', 1, 500);
    insert into schedule_break_clips (schedule_entry_id, break_position,
      position, source_kind, media_item_id, kind, duration_ms)
    values ('entry', 1, 2, 'media_item', 'b', 'commercial', 45);
    insert into channel_clip_progress
      (channel_id, cycle_key, sequence_number, progress)
    values ('channel', 'commercial', 162, '{"cycle":1}');`,

  57: `
    update channel_break_settings set infomercial_start_minute = 1380,
      infomercial_end_minute = 251, hide_infomercial_titles = 1;`,

  58: `
    update channel_schedule_states
      set pending_rebuild = 'interrupt', pending_interrupt_entry_id = 'entry';`,

  59: `
    insert into programming_blocks (id, channel_id, source_kind, round_number,
      turn_index, starts_at, marathon, checkpoint, created_at, updated_at,
      infomercial_window)
    values ('window', 'channel', 'media_item', 261, 262, 263, 0, '{}', 264, 265,
      1);`,
};

/** One row of any table, by column name. */
export type UpgradedRow = Readonly<Record<string, unknown>>;

/**
 * The migrations that change or delete existing rows on purpose, by number.
 * Each gives what the upgrade must make of a row from an older database, or
 * undefined for one it deletes. The tests refuse any other change.
 */
export const ROWS_CHANGED_ON_PURPOSE: Readonly<
  Record<number, (table: string, row: UpgradedRow) => UpgradedRow | undefined>
> = {};
