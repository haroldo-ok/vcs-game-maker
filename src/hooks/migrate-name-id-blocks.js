'use strict';

// The "by ID" blocks became the "ID" choice of the "name / ID" dropdown of the block that picks the same card by name (see
// blocks/name-or-id.js): each one gets the type of the named block, the dropdown set to ID (its field and the block's mutation) and keeps its
// inputs and fields, which have the same names there (the trigger number of "On trigger number" is TRIGGER_NUM now: the named block has a
// TRIGGER field). Same shape as hooks/migrate-ball-fire-blocks.js (workspace XML string in, string out) and called from the same two places:
// main.js's startup pass and Project.vue's Open Project handler.
const BY_ID_BLOCKS = {
  data_table_size_by_id: {type: 'data_table_size'},
  data_get_element_by_id: {type: 'data_get_element'},
  data_get_bit_by_id: {type: 'data_get_bit'},
  music_play_song_by_id: {type: 'music_play_song'},
  music_song_playing_by_number: {type: 'music_song_playing'},
  music_song_stopped_by_number: {type: 'music_song_stopped_by_id'},
  music_note_played_by_id: {type: 'music_note_played'},
  scene_set_by_id: {type: 'scene_set'},
  trigger_on_by_number: {type: 'trigger_on', inputs: {TRIGGER: 'TRIGGER_NUM'}},
  sprite_player_set_animation_id: {type: 'sprite_player_set_animation'},
  speech_use_voice_id: {type: 'speech_use_voice'},
  speech_say_card: {type: 'speech_say_text'},
  text_minikernel_show_by_id: {type: 'text_minikernel_show_named'},
  text_minikernel_show_by_id_row: {type: 'text_minikernel_show_named_row'},
  text_minikernel_show_by_id_scroll: {type: 'text_minikernel_show_named_scroll'},
};

export const migrateNameIdBlocksInWorkspaceXml = (workspaceXml) => {
  if (!workspaceXml) return workspaceXml;
  try {
    const doc = new DOMParser().parseFromString(workspaceXml, 'text/xml');
    if (doc.querySelector('parsererror')) return workspaceXml;
    let changed = false;
    const selector = Object.keys(BY_ID_BLOCKS).map((type) => `block[type="${type}"], shadow[type="${type}"]`).join(', ');
    doc.querySelectorAll(selector).forEach((block) => {
      changed = true;
      const {type, inputs = {}} = BY_ID_BLOCKS[block.getAttribute('type')];
      block.setAttribute('type', type);
      [...block.children].filter((child) => child.localName === 'value' && inputs[child.getAttribute('name')])
          .forEach((value) => value.setAttribute('name', inputs[value.getAttribute('name')]));
      const field = doc.createElementNS(block.namespaceURI, 'field');
      field.setAttribute('name', 'PICK_BY');
      field.textContent = 'id';
      block.insertBefore(field, block.firstChild);
      const mutation = doc.createElementNS(block.namespaceURI, 'mutation');
      mutation.setAttribute('pick', 'id');
      block.insertBefore(mutation, block.firstChild);
    });
    if (!changed) return workspaceXml;
    return new XMLSerializer().serializeToString(doc);
  } catch (e) {
    console.error('Failed to migrate the by ID blocks in the workspace', e);
    return workspaceXml;
  }
};

const WORKSPACE_KEY = 'vcs-game-maker.workspace';

// A no-op once already migrated or on a brand-new install, so it is safe to call on every launch.
export const migrateNameIdBlocksInLocalStorage = () => {
  const workspaceXml = localStorage.getItem(WORKSPACE_KEY);
  if (!workspaceXml) return;
  const migrated = migrateNameIdBlocksInWorkspaceXml(workspaceXml);
  if (migrated != null && migrated !== workspaceXml) {
    localStorage.setItem(WORKSPACE_KEY, migrated);
  }
};
