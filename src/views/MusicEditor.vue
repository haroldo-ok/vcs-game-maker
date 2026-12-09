<template>
  <div @pointerdown.capture="prepareAudio">
    <v-card flat :ripple="false" class="editor-container">
      <v-card-title>Music (beta 1.5)</v-card-title>
      <v-card-text class="tab-intro-section">
        <p class="v-messages theme--light v-messages__message music-intro-paragraph">
          Compose songs here, then play one at runtime with a "Play song" block (Actions tab).
          A song is a sequence of patterns (drag to reorder, or repeat one in a row); each
          pattern holds one or more instrument tracks, note by note, with its tempo if it
          needs one.
        </p>
      </v-card-text>
      <div class="music-toolbar" :class="{'music-toolbar-scrolled': isMusicToolbarScrolled}" v-if="activeSong()">
        <div class="music-toolbar-row">
          <v-btn
            icon
            small
            :title="UNDO_TITLE"
            class="music-flat-icon-btn music-icon-btn-size"
            :disabled="!canToolbarHistory('undo')"
            @click="() => handleToolbarHistory('undo')"
          >
            <v-icon>mdi-undo</v-icon>
          </v-btn>
          <v-btn
            icon
            small
            :title="REDO_TITLE"
            class="music-flat-icon-btn music-icon-btn-size"
            :disabled="!canToolbarHistory('redo')"
            @click="() => handleToolbarHistory('redo')"
          >
            <v-icon>mdi-redo</v-icon>
          </v-btn>
          <v-divider class="music-toolbar-divider" vertical />
          <v-btn
            icon
            small
            title="Save every song in this project (with the instruments they use) to a single .JSON song bank file"
            class="music-flat-icon-btn music-icon-btn-size"
            @click="handleExportSongBank"
          >
            <v-icon>mdi-database-export</v-icon>
          </v-btn>
          <v-btn
            icon
            small
            title="Load a .JSON song bank file - a song whose name matches one already here has its contents replaced; every other song in the file is added"
            class="music-flat-icon-btn music-icon-btn-size"
            @click="handleImportSongBank"
          >
            <v-icon>mdi-database-import</v-icon>
          </v-btn>
          <v-divider class="music-toolbar-divider" vertical />
          <v-btn
            icon
            small
            title="Export song to .JSON file"
            class="music-flat-icon-btn music-icon-btn-size"
            @click="() => handleExportSong(activeSong())"
          >
            <v-icon>mdi-export</v-icon>
          </v-btn>
          <v-btn
            icon
            small
            title="Import song from .JSON file"
            class="music-flat-icon-btn music-icon-btn-size"
            @click="() => handleImportSong(activeSong())"
          >
            <v-icon>mdi-import</v-icon>
          </v-btn>
          <v-btn
            icon
            small
            title="Export song to a .MID file (a MIDI track for each channel, at the song's tempo)"
            class="music-flat-icon-btn music-icon-btn-size"
            @click="() => handleExportSongMidi(activeSong())"
          >
            <v-icon>mdi-file-music-outline</v-icon>
          </v-btn>
          <v-btn
            icon
            small
            title="Import a .MID file: as a new song or in place of this one (a dialog after the file is picked sets the channel and instrument of each of its tracks)"
            class="music-flat-icon-btn music-icon-btn-size"
            @click="handleImportSongMidi"
          >
            <v-icon>mdi-file-music</v-icon>
          </v-btn>
          <v-divider class="music-toolbar-divider" vertical />
          <v-btn
            icon
            small
            class="music-flat-icon-btn music-icon-btn-size"
            :class="{'music-icon-btn-active': autoFollowPlayback}"
            :title="autoFollowPlayback ?
              'Auto-switch to whichever pattern is playing: on' :
              'Auto-switch to whichever pattern is playing: off'"
            @click="autoFollowPlayback = !autoFollowPlayback"
          >
            <v-icon small>mdi-target</v-icon>
          </v-btn>
          <v-btn
            icon
            small
            :title="activeSong().loop ?
              'Loop the song until stopped (on) - the same switch as the Sequencer\'s' :
              'Loop the song until stopped (off) - the same switch as the Sequencer\'s'"
            :class="['music-flat-icon-btn', 'music-icon-btn-size', {'music-icon-btn-active': activeSong().loop}]"
            @click="() => handleToggleLoopSong(activeSong())"
          >
            <v-icon small>{{ activeSong().loop ? 'mdi-repeat' : 'mdi-repeat-off' }}</v-icon>
          </v-btn>
          <v-btn
            icon
            small
            title="Stop the song or pattern playing (Space)"
            class="music-flat-icon-btn music-icon-btn-size"
            @click="handleStop"
          >
            <v-icon>mdi-stop</v-icon>
          </v-btn>
          <v-btn
            icon
            small
            :title="playingSongId === activeSong().id ? 'Playing...' : 'Play the song: every lane of the Sequencer (Space)'"
            :class="['music-flat-icon-btn', 'music-icon-btn-size',
              {'music-icon-btn-active': playingSongId === activeSong().id}]"
            @click="() => handlePlaySong(activeSong())"
          >
            <v-icon>{{ playingSongId === activeSong().id ? 'mdi-volume-high' : 'mdi-play' }}</v-icon>
          </v-btn>
          <v-divider class="music-toolbar-divider" vertical />
          <DimControls description="When DIM is on, every note plays at the volume set here, as a percentage of its set volume (the same setting as the Sound tab's DIM, so changing it here changes it there too). Off: notes play at their set volume." />
        </div>
        <v-divider class="music-divider" />
      </div>
      <v-card-text class="song-list-section">
        <template v-for="song in activeSongArray">
          <div
            :key="song.id"
            class="song-card"
            :data-song-id="song.id"
          >
                <div class="music-id-badge">ID:{{ song.id }}<graphic-bytes :measured="measuredGraphicBytes.songs[song.id]" :graphic="song"
                  :estimate="songBytesEstimates[song.id]" what="song"
                  estimate-title="About how many ROM bytes this song's note data takes: its patterns made into pages for each channel, a pattern played again counted once; a build measures it" /></div>

                <v-card-text class="music-name-section pattern-name-row song-name-row">
                  <v-combobox
                    class="music-name-field"
                    label="Song name"
                    item-text="text"
                    :items="songOptions()"
                    :value="songName(activeSongId())"
                    @change="(value) => handleSongFieldChange(value)"
                  />
                  <div class="pattern-actions-row">
                    <v-btn icon small class="music-icon-btn-size" title="Add song" @click="handleAddSong">
                      <v-icon small>mdi-plus</v-icon>
                    </v-btn>
                    <v-btn icon small class="music-icon-btn-size" title="Duplicate this song" @click="() => handleDuplicateSong(song)">
                      <v-icon small>mdi-content-duplicate</v-icon>
                    </v-btn>
                    <confirm-delete-menu
                      v-if="state.songs.length > 1"
                      title="Delete this song?"
                      activator-title="Delete this song"
                      icon-btn-class="music-icon-btn-size"
                      @confirm="handleDeleteSong(song)"
                    />
                  </div>
                  <v-text-field
                    class="tempo-field"
                    label="Tempo (BPM)"
                    type="number"
                    :min="minTempo"
                    :max="maxTempo"
                    v-model.number="song.tempo"
                    @change="() => handleTempoChange(song)"
                  />
                </v-card-text>

                <v-card-text class="music-sequence-section">
                  <div class="option-section-header" @click="() => toggleSequenceCollapsed(song)">
                    <v-btn icon small :title="isSequenceCollapsed(song) ? 'Show this song\'s sequence' : 'Hide this song\'s sequence'">
                      <v-icon>{{ isSequenceCollapsed(song) ? 'mdi-chevron-right' : 'mdi-chevron-down' }}</v-icon>
                    </v-btn>
                    <span class="text-subtitle-1">Sequencer</span>
                  </div>
                  <div v-if="!isSequenceCollapsed(song)" class="playlist">
                    <div class="piano-roll-zoom-row sequencer-toolbar">
                      <div class="subdivision-controls">
                        <v-btn
                          icon
                          small
                          :title="UNDO_TITLE"
                          class="music-flat-icon-btn music-icon-btn-size piano-roll-transport-btn"
                          :disabled="!reorderCanUndo"
                          @click="handleSequencerUndo"
                        >
                          <v-icon small>mdi-undo</v-icon>
                        </v-btn>
                        <v-btn
                          icon
                          small
                          :title="REDO_TITLE"
                          class="music-flat-icon-btn music-icon-btn-size piano-roll-transport-btn"
                          :disabled="!reorderCanRedo"
                          @click="handleSequencerRedo"
                        >
                          <v-icon small>mdi-redo</v-icon>
                        </v-btn>
                        <v-divider class="music-toolbar-divider" vertical />
                        <v-btn
                          icon
                          small
                          title="Move (drag a clip along its lane or to another lane; drag its right edge to repeat it)"
                          class="music-flat-icon-btn music-icon-btn-size piano-roll-tool-btn music-icon-btn-active"
                        >
                          <v-icon small>mdi-cursor-move</v-icon>
                        </v-btn>
                        <v-divider class="music-toolbar-divider" vertical />
                        <v-btn
                          icon
                          small
                          class="music-flat-icon-btn music-icon-btn-size snap-toggle-btn"
                          :class="{'music-icon-btn-active': sequencerSnapEnabled, 'snap-toggle-btn-off': !sequencerSnapEnabled}"
                          :title="sequencerSnapEnabled ?
                            'Disable clip snap (move clips freely, ignoring the slice count beside it)' :
                            'Enable clip snap (clips start on the slices of a step set beside it)'"
                          @click="() => { sequencerSnapEnabled = !sequencerSnapEnabled; }"
                        >
                          <v-icon small>mdi-magnet</v-icon>
                        </v-btn>
                        <v-select
                          dense
                          hide-details
                          single-line
                          class="subdivision-select"
                          title="Clip snap (slices per step)"
                          :items="subdivisionOptionItems"
                          v-model="sequencerSubdivision"
                        />
                        <v-divider class="music-toolbar-divider" vertical />
                        <v-menu>
                          <template v-slot:activator="{ on, attrs }">
                            <v-btn
                              icon
                              small
                              title="Add pattern (at the end of the lane chosen beside it)"
                              class="music-flat-icon-btn music-icon-btn-size"
                              v-bind="attrs"
                              v-on="on"
                            >
                              <v-icon small>mdi-playlist-plus</v-icon>
                            </v-btn>
                          </template>
                          <v-list dense>
                            <v-list-item
                              v-for="option in patternOptions(song)"
                              v-bind:key="option.value"
                              @click="() => handleAddClip(song, option.value)"
                            >
                              <v-list-item-title>{{ option.text }}</v-list-item-title>
                            </v-list-item>
                          </v-list>
                        </v-menu>
                        <v-select
                          dense
                          hide-details
                          single-line
                          class="subdivision-select playlist-add-lane"
                          title="The lane Add pattern puts the pattern on"
                          :items="playlistLanes()"
                          v-model="playlistAddLane"
                        />
                      </div>
                      <div class="piano-roll-zoom-and-playback">
                        <div class="piano-roll-zoom-controls">
                          <v-btn icon small class="piano-roll-zoom-icon-btn music-flat-icon-btn music-icon-btn-size" title="Fit zoom to this song's clips"
                            @click="() => handleFitSequencerZoom(song)">
                            <v-icon small>mdi-backup-restore</v-icon>
                          </v-btn>
                          <span class="piano-roll-zoom-label">{{ Math.round(sequencerZoom * 100) }}%</span>
                          <v-btn icon small class="piano-roll-zoom-icon-btn music-flat-icon-btn music-icon-btn-size" title="Zoom out" @click="() => stepSequencerZoom(-1)">
                            <v-icon small>mdi-magnify-minus-outline</v-icon>
                          </v-btn>
                          <v-slider
                            dense
                            hide-details
                            min="25"
                            max="1600"
                            class="piano-roll-zoom-slider"
                            :value="Math.round(sequencerZoom * 100)"
                            @input="(percent) => { sequencerZoom = percent / 100; }"
                          />
                          <v-btn icon small class="piano-roll-zoom-icon-btn music-flat-icon-btn music-icon-btn-size" title="Zoom in" @click="() => stepSequencerZoom(1)">
                            <v-icon small>mdi-magnify-plus-outline</v-icon>
                          </v-btn>
                        </div>
                        <!-- (The song's loop, stop and play, as the Pattern Editor's toolbar has the pattern's; the same as the Music toolbar's.) -->
                        <div class="pattern-playback-controls">
                          <v-btn
                            icon
                            small
                            :title="song.loop ? 'Loop the song until stopped (on)' : 'Loop the song until stopped (off)'"
                            :class="['music-flat-icon-btn', 'music-icon-btn-size', {'music-icon-btn-active': song.loop}]"
                            @click="() => handleToggleLoopSong(song)"
                          >
                            <v-icon small>{{ song.loop ? 'mdi-repeat' : 'mdi-repeat-off' }}</v-icon>
                          </v-btn>
                          <v-btn
                            icon
                            small
                            title="Stop the song or pattern playing (Space)"
                            class="music-flat-icon-btn music-icon-btn-size"
                            @click="handleStop"
                          >
                            <v-icon>mdi-stop</v-icon>
                          </v-btn>
                          <v-btn
                            icon
                            small
                            :title="playingSongId === song.id ? 'Playing...' : 'Play the song: every lane of the Sequencer (Space)'"
                            :class="['music-flat-icon-btn', 'music-icon-btn-size', {'music-icon-btn-active': playingSongId === song.id}]"
                            @click="() => handlePlaySong(song)"
                          >
                            <v-icon>{{ playingSongId === song.id ? 'mdi-volume-high' : 'mdi-play' }}</v-icon>
                          </v-btn>
                        </div>
                      </div>
                    </div>
                    <div class="playlist-scroll">
                      <div class="piano-roll-step-header playlist-header">
                        <div class="piano-roll-label-spacer playlist-label-spacer" />
                        <div class="playlist-columns" :style="playlistTrackStyle(song)">
                          <div
                            v-for="mark in playlistRulerMarks(song)"
                            v-bind:key="mark.step"
                            class="piano-roll-step-number playlist-step-number"
                            :class="{'playlist-step-number-narrow': !mark.centred}"
                            :style="{flex: `0 0 ${mark.width}`}"
                          >{{ mark.label ? mark.step + 1 : '' }}</div>
                          <div class="playlist-playhead" :data-playhead-song="song.id" />
                        </div>
                      </div>
                      <div class="playlist-rows">
                        <div
                          v-for="lane in playlistLanes()"
                          v-bind:key="lane.value"
                          class="piano-roll-row playlist-row"
                          :data-playlist-lane="lane.value"
                        >
                          <div
                            class="piano-roll-label playlist-lane-label"
                            :style="{height: `${playlistLaneHeightOf(lane.value)}px`}"
                            :title="`Lane of ${lane.text}: the instrument rows set to Any (lane) play on this channel. Double-click to expand or ` +
                              'collapse it (expanded, its clips show their notes)'"
                            @dblclick="() => togglePlaylistLane(lane.value)"
                          >{{ lane.text }}</div>
                          <div class="playlist-columns playlist-lane" :style="playlistTrackStyle(song)">
                            <div class="playlist-clips">
                              <div
                                v-for="clip in clipsOnLane(song, lane.value)"
                                v-bind:key="clip.index"
                                class="playlist-clip"
                                :class="{'playlist-clip-blocked': clipBlocked(song, clip), 'playlist-clip-playing': clipPlaying(song, clip)}"
                                :style="clipStyle(song, clip)"
                                :title="`Clip ${clip.index + 1} (its place among the song's clips, for the &quot;When sequence chip ... has finished ` +
                                  'playing&quot; blocks). Click to edit this pattern; drag to move it (along the lane or to another); drag its right edge ' +
                                  'to make it longer or shorter'"
                                @mousedown="(event) => handleClipPointerDown(song, clip, event)"
                              >
                                <span class="sequence-chip-id-badge" title="The ID of this clip's pattern">ID:{{ clip.patternId }}</span>
                                <span class="playlist-clip-name">{{ patternName(song, clip.patternId) }}<template v-if="clip.count > 1"> ×{{ clip.count }}</template></span>
                                <template v-if="playlistNotesShown(lane.value)">
                                  <div
                                    v-for="bar in clipNoteBars(song, clip)"
                                    v-bind:key="bar.key"
                                    class="playlist-clip-note"
                                    :style="bar.style"
                                  />
                                </template>
                                <span
                                  class="playlist-clip-remove"
                                  title="Remove this clip"
                                  @mousedown.stop
                                  @click.stop="() => handleRemoveClip(song, clip)"
                                >×</span>
                                <div
                                  class="playlist-clip-resize"
                                  title="Drag to make this clip longer (the pattern repeats) or shorter (cut on the snap, also shorter than the pattern)"
                                  @mousedown="(event) => handleClipPointerDown(song, clip, event, 'repeat')"
                                ></div>
                              </div>
                            </div>
                            <div
                              v-for="mark in playlistRulerMarks(song)"
                              v-bind:key="mark.step"
                              class="piano-roll-cell playlist-cell"
                              :style="{flex: `0 0 ${mark.width}`, height: `${playlistLaneHeightOf(lane.value)}px`}"
                            />
                            <div class="playlist-playhead" :data-playhead-song="song.id" />
                          </div>
                        </div>
                      </div>
                    </div>
                    <div
                      class="piano-roll-height-resize-handle"
                      title="Drag to make the lanes taller or shorter (tall lanes show the notes of each clip's pattern)"
                      @mousedown.prevent="startPlaylistResize"
                    />
                  </div>

                  <template v-if="activePattern(song)">
                  <v-divider class="my-2" />
                  <div
                    class="option-section-header"
                    @click="() => togglePatternCollapsed(song, activePattern(song))"
                  >
                    <v-btn icon small :title="isPatternCollapsed(song, activePattern(song)) ? 'Expand this pattern' : 'Collapse this pattern'">
                      <v-icon>{{ isPatternCollapsed(song, activePattern(song)) ? 'mdi-chevron-right' : 'mdi-chevron-down' }}</v-icon>
                    </v-btn>
                    <span class="text-subtitle-1">Pattern Editor</span>
                  </div>
                  <div v-if="!isPatternCollapsed(song, activePattern(song))" class="option-section-content pattern-section-content">
                    <v-card-text class="music-name-section pattern-name-row">
                      <div class="music-id-badge option-section-pattern-id-badge">ID:{{ activePattern(song).id }}</div>
                      <v-combobox
                        class="music-name-field"
                        label="Pattern name"
                        item-text="text"
                        :items="patternOptions(song)"
                        :value="patternName(song, activePatternId(song))"
                        @change="(value) => handlePatternFieldChange(song, value)"
                      />
                      <v-text-field
                        class="steps-field"
                        label="Length (steps)"
                        type="number"
                        :min="minPatternSteps"
                        :max="maxPatternSteps"
                        v-model.number="activePattern(song).stepCount"
                        @input="() => handleStepCountTyping(song, activePattern(song))"
                        @change="() => handleStepCountChange(song, activePattern(song))"
                      />
                      <div class="pattern-actions-row">
                        <v-btn icon small class="music-icon-btn-size" title="Add pattern" @click="() => handleAddPattern(song)">
                          <v-icon small>mdi-plus</v-icon>
                        </v-btn>
                        <v-btn icon small class="music-icon-btn-size" title="Duplicate this pattern" @click="() => handleDuplicatePattern(song, activePattern(song))">
                          <v-icon small>mdi-content-duplicate</v-icon>
                        </v-btn>
                        <confirm-delete-menu
                          v-if="song.patterns.length > 1"
                          title="Delete this pattern?"
                          activator-title="Delete this pattern"
                          icon-btn-class="music-icon-btn-size"
                          @confirm="handleDeletePattern(song, activePattern(song))"
                        />
                      </div>
                      <div class="pattern-length-tempo-group">
                        <v-checkbox
                          class="use-song-tempo-checkbox"
                          title="Use this pattern's tempo instead of the song's"
                          hide-details
                          v-model="activePattern(song).useOwnTempo"
                          @change="handleChildChange"
                        />
                        <v-text-field
                          class="tempo-field"
                          label="Tempo (BPM)"
                          type="number"
                          :min="minTempo"
                          :max="maxTempo"
                          :disabled="!activePattern(song).useOwnTempo"
                          v-model.number="activePattern(song).tempo"
                          @change="() => handleTempoChange(activePattern(song))"
                        />
                      </div>
                    </v-card-text>

                    <v-card-text class="track-section">
                      <div class="instruments-label-row">
                        <v-btn
                          icon
                          x-small
                          :title="isInstrumentsCollapsed(song) ?
                            'Show this pattern\'s instruments' : 'Hide this pattern\'s instruments'"
                          class="instruments-collapse-btn"
                          @click="() => toggleInstrumentsCollapsed(song)"
                        >
                          <v-icon small>
                            {{ isInstrumentsCollapsed(song) ? 'mdi-chevron-right' : 'mdi-chevron-down' }}
                          </v-icon>
                        </v-btn>
                        <div class="music-section-label">
                          Instruments
                        </div>
                      </div>
                      <template v-if="!isInstrumentsCollapsed(song)">
                      <div class="track-grid">
                      <div
                        v-for="track in activePattern(song).tracks"
                        v-bind:key="track.id"
                        class="track-row"
                      >
                        <div class="track-instrument-row">
                          <v-btn
                            icon
                            small
                            :title="isActiveTrack(activePattern(song), track) ?
                              'Currently editing this instrument\'s notes' : 'Click to edit this instrument\'s notes'"
                            @click="() => setActiveTrack(activePattern(song), track)"
                          >
                            <v-icon small :color="isActiveTrack(activePattern(song), track) ? 'primary' : undefined">
                              {{ isActiveTrack(activePattern(song), track) ? 'mdi-radiobox-marked' : 'mdi-radiobox-blank' }}
                            </v-icon>
                          </v-btn>
                          <div
                            class="instrument-color-dot"
                            :style="{backgroundColor: instrumentColor(track)}"
                            title="This instrument's note color - set it on its Sound tab card"
                          />
                          <v-select
                            dense
                            hide-details
                            label="Instrument"
                            class="track-instrument-select"
                            :items="soundEffectOptions()"
                            v-model="track.soundEffectId"
                            @change="() => handleInstrumentChange(song, activePattern(song), track)"
                          />
                          <v-select
                            dense
                            hide-details
                            label="Channel"
                            class="track-channel-select"
                            :items="channelItemsFor(track)"
                            :disabled="isVoiceTrack(track)"
                            :title="isVoiceTrack(track) ? 'A voice is spoken by the AtariVox, which says one phrase at a time: the music channel that keeps the time of its notes is chosen for you' : undefined"
                            :value="shownTrackChannel(track)"
                            @change="(value) => { track.channel = value; handleChildChange(); }"
                          />
                          <div class="track-icon-group">
                            <v-btn
                              icon
                              small
                              class="music-flat-icon-btn music-icon-btn-size"
                              :title="isTrackHidden(activePattern(song), track) ?
                                'Show this instrument\'s notes in the piano roll' : 'Hide this instrument\'s notes in the piano roll'"
                              @click="() => handleToggleTrackVisibility(activePattern(song), track)"
                            >
                              <v-icon small>{{ isTrackHidden(activePattern(song), track) ? 'mdi-eye-off' : 'mdi-eye' }}</v-icon>
                            </v-btn>
                            <v-btn
                              icon
                              small
                              class="music-flat-icon-btn music-icon-btn-size"
                              :class="{'music-icon-btn-active': explicitlyMutedTrack(song, track)}"
                              :title="explicitlyMutedTrack(song, track) ?
                                'Unmute this instrument during playback (every pattern in this song)' :
                                'Mute this instrument during playback (every pattern in this song)'"
                              @click="() => handleToggleTrackMute(song, activePattern(song), track)"
                            >
                              <v-icon small>{{ explicitlyMutedTrack(song, track) ? 'mdi-alpha-m-box' : 'mdi-alpha-m-box-outline' }}</v-icon>
                            </v-btn>
                            <v-btn
                              icon
                              small
                              class="music-flat-icon-btn music-icon-btn-size"
                              :class="{'music-icon-btn-active': isTrackSoloed(song, track)}"
                              :title="isTrackSoloed(song, track) ?
                                'Unsolo this instrument' :
                                'Solo this instrument (silences every other instrument in this song during playback)'"
                              @click="() => handleToggleTrackSolo(song, activePattern(song), track)"
                            >
                              <v-icon small>{{ isTrackSoloed(song, track) ? 'mdi-alpha-s-box' : 'mdi-alpha-s-box-outline' }}</v-icon>
                            </v-btn>
                            <v-btn
                              icon
                              small
                              class="music-flat-icon-btn music-icon-btn-size"
                              title="Copy this instrument's notes"
                              @click="() => handleCopyTrack(track)"
                            >
                              <v-icon small>mdi-content-copy</v-icon>
                            </v-btn>
                            <v-btn
                              icon
                              small
                              class="music-flat-icon-btn music-icon-btn-size"
                              :disabled="!copiedTrackNotes"
                              title="Paste copied notes onto this instrument"
                              @click="() => handlePasteTrack(track)"
                            >
                              <v-icon small>mdi-content-paste</v-icon>
                            </v-btn>
                            <v-menu v-if="activePattern(song).tracks.length > 1" top>
                              <template v-slot:activator="{ on, attrs }">
                                <v-btn
                                  icon
                                  small
                                  class="music-flat-icon-btn music-icon-btn-size"
                                  title="Remove this instrument row"
                                  v-bind="attrs"
                                  v-on="on"
                                >
                                  <v-icon small>mdi-delete</v-icon>
                                </v-btn>
                              </template>
                              <v-card>
                                <v-card-title>Remove this instrument row?</v-card-title>
                                <v-list>
                                  <v-list-item @click="() => handleDeleteTrack(activePattern(song), track)">
                                    <v-list-item-icon><v-icon>mdi-check</v-icon></v-list-item-icon>
                                    <v-list-item-title>Yes, remove</v-list-item-title>
                                  </v-list-item>
                                  <v-list-item link>
                                    <v-list-item-icon><v-icon>mdi-cancel</v-icon></v-list-item-icon>
                                    <v-list-item-title>No, don't remove</v-list-item-title>
                                  </v-list-item>
                                </v-list>
                              </v-card>
                            </v-menu>
                          </div>
                        </div>
                      </div>
                      </div>

                      <v-btn text small class="add-track-button plain-btn" @click="() => handleAddTrack(activePattern(song))">
                        <v-icon left small>mdi-plus</v-icon>
                        Add instrument
                      </v-btn>
                      </template>
                      <div v-else class="instruments-collapsed-summary">
                        <v-chip
                          v-for="track in activePattern(song).tracks"
                          v-bind:key="track.id"
                          small
                          :color="instrumentColor(track)"
                          :style="{color: instrumentTextColor(track)}"
                          class="instrument-summary-chip"
                          :class="{'instrument-summary-chip-active': isActiveTrack(activePattern(song), track)}"
                          title="Click to edit this instrument's notes"
                          @click="() => setActiveTrack(activePattern(song), track)"
                        >
                          {{ trackSoundEffect(track) ? (trackSoundEffect(track).name || 'Unnamed') : 'No instrument set' }}
                        </v-chip>
                      </div>

                      <v-divider v-if="activePattern(song).tracks.length" class="instruments-piano-divider"></v-divider>

                      <div
                        class="piano-roll-zoom-row"
                        v-if="activePattern(song).tracks.length"
                        :style="{top: `${musicToolbarHeight}px`}"
                      >
                        <div class="subdivision-controls">
                          <v-btn
                            icon
                            small
                            :title="UNDO_TITLE"
                            class="music-flat-icon-btn music-icon-btn-size piano-roll-transport-btn"
                            :disabled="!canUndoPattern(activePattern(song)) && !reorderCanUndo"
                            @click="() => handleUndoPattern(song, activePattern(song))"
                          >
                            <v-icon small>mdi-undo</v-icon>
                          </v-btn>
                          <v-btn
                            icon
                            small
                            :title="REDO_TITLE"
                            class="music-flat-icon-btn music-icon-btn-size piano-roll-transport-btn"
                            :disabled="!canRedoPattern(activePattern(song)) && !reorderCanRedo"
                            @click="() => handleRedoPattern(song, activePattern(song))"
                          >
                            <v-icon small>mdi-redo</v-icon>
                          </v-btn>
                          <v-divider class="music-toolbar-divider" vertical />
                          <v-btn
                            icon
                            small
                            title="Move (V, drag a placed note to a different pitch/step)"
                            class="music-flat-icon-btn music-icon-btn-size piano-roll-tool-btn"
                            :class="{'music-icon-btn-active': pianoRollTool === 'move'}"
                            @click="() => setPianoRollTool('move')"
                          >
                            <v-icon small>mdi-cursor-move</v-icon>
                          </v-btn>
                          <v-btn
                            icon
                            small
                            title="Draw (B, click to place a note)"
                            class="music-flat-icon-btn music-icon-btn-size piano-roll-tool-btn"
                            :class="{'music-icon-btn-active': pianoRollTool === 'draw'}"
                            @click="() => setPianoRollTool('draw')"
                          >
                            <v-icon small>mdi-pencil</v-icon>
                          </v-btn>
                          <v-btn
                            icon
                            small
                            title="Erase (E, click a placed note to remove it)"
                            class="music-flat-icon-btn music-icon-btn-size piano-roll-tool-btn"
                            :class="{'music-icon-btn-active': pianoRollTool === 'erase'}"
                            @click="() => setPianoRollTool('erase')"
                          >
                            <v-icon small>mdi-eraser</v-icon>
                          </v-btn>
                          <v-btn
                            icon
                            small
                            title="Rectangle select (M, drag to select multiple notes - use Move to drag them together)"
                            class="music-flat-icon-btn music-icon-btn-size piano-roll-tool-btn"
                            :class="{'music-icon-btn-active': pianoRollTool === 'select'}"
                            @click="() => setPianoRollTool('select')"
                          >
                            <svg class="v-icon piano-roll-marquee-icon" viewBox="0 0 24 24">
                              <rect x="3.5" y="3.5" width="17" height="17" />
                            </svg>
                          </v-btn>
                          <v-divider class="music-toolbar-divider" vertical />
                          <v-btn
                            icon
                            small
                            class="music-flat-icon-btn music-icon-btn-size snap-toggle-btn"
                            :class="{'music-icon-btn-active': snapEnabled, 'snap-toggle-btn-off': !snapEnabled}"
                            :title="snapEnabled ?
                              'Disable note duration snap (place/resize notes freely, ignoring the slice count below)' :
                              'Enable note duration snap (place/resize notes snapped to the slice count below)'"
                            @click="handleToggleSnap"
                          >
                            <v-icon small>mdi-magnet</v-icon>
                          </v-btn>
                          <v-select
                            dense
                            hide-details
                            single-line
                            class="subdivision-select"
                            title="Note duration snap (slices per step)"
                            :items="subdivisionOptionItems"
                            v-model="state.subdivision"
                            @change="handleChangeSubdivision"
                          />
                          <v-divider class="music-toolbar-divider" vertical />
                          <v-btn
                            icon
                            small
                            :title="midiTitle()"
                            :disabled="!midiAvailable"
                            class="music-flat-icon-btn music-icon-btn-size"
                            :class="{'music-icon-btn-active': midiOn}"
                            @click="handleToggleMidi"
                          >
                            <v-icon small>mdi-piano</v-icon>
                          </v-btn>
                          <v-btn
                            icon
                            small
                            :title="midiRecord ?
                              'Record from the MIDI keyboard (on): while the pattern plays, each key held writes its note at the playhead' :
                              'Record from the MIDI keyboard (off): plays the pattern, and each key held writes its note at the playhead'"
                            :disabled="!midiAvailable"
                            class="music-flat-icon-btn music-icon-btn-size midi-record-btn"
                            :class="{'music-icon-btn-active': midiRecord, 'midi-record-btn-on': midiRecord}"
                            @click="() => handleToggleMidiRecord(song)"
                          >
                            <v-icon small>mdi-record</v-icon>
                          </v-btn>
                          <v-btn
                            icon
                            small
                            :title="midiStepMode ?
                              'Step by step from the MIDI keyboard (on): each key writes its note at the cursor and moves it on (Left / Right move the cursor a step)' :
                              'Step by step from the MIDI keyboard (off): each key writes its note at the cursor and moves it on (Left / Right move the cursor a step)'"
                            :disabled="!midiAvailable"
                            class="music-flat-icon-btn music-icon-btn-size"
                            :class="{'music-icon-btn-active': midiStepMode}"
                            @click="() => handleToggleMidiStepMode(song)"
                          >
                            <v-icon small>mdi-debug-step-over</v-icon>
                          </v-btn>
                        </div>
                        <div class="piano-roll-zoom-and-playback">
                          <div class="piano-roll-zoom-controls">
                            <v-btn icon small class="piano-roll-zoom-icon-btn music-flat-icon-btn music-icon-btn-size" title="Fit zoom to this pattern's length"
                              @click="() => handleFitZoom(song, activePattern(song))">
                              <v-icon small>mdi-backup-restore</v-icon>
                            </v-btn>
                            <span class="piano-roll-zoom-label">{{ Math.round(pianoRollZoom * 100) }}%</span>
                            <v-btn icon small class="piano-roll-zoom-icon-btn music-flat-icon-btn music-icon-btn-size" title="Zoom out" @click="() => stepPianoRollZoom(-1)">
                              <v-icon small>mdi-magnify-minus-outline</v-icon>
                            </v-btn>
                            <v-slider
                              dense
                              hide-details
                              min="25"
                              max="1600"
                              class="piano-roll-zoom-slider"
                              :value="Math.round(pianoRollZoom * 100)"
                              @input="(percent) => { pianoRollZoom = percent / 100; }"
                            />
                            <v-btn icon small class="piano-roll-zoom-icon-btn music-flat-icon-btn music-icon-btn-size" title="Zoom in" @click="() => stepPianoRollZoom(1)">
                              <v-icon small>mdi-magnify-plus-outline</v-icon>
                            </v-btn>
                          </div>
                          <div class="pattern-playback-controls">
                            <v-btn
                              icon
                              small
                              title="Export pattern to .JSON file (Shift+E)"
                              class="music-flat-icon-btn music-icon-btn-size"
                              @click="() => handleExportPattern(activePattern(song))"
                            >
                              <v-icon>mdi-export</v-icon>
                            </v-btn>
                            <v-btn
                              icon
                              small
                              title="Import pattern from .JSON file (Shift+I)"
                              class="music-flat-icon-btn music-icon-btn-size"
                              @click="() => handleImportPattern(song, activePattern(song))"
                            >
                              <v-icon>mdi-import</v-icon>
                            </v-btn>
                            <v-btn
                              icon
                              small
                              :title="song.patternPreviewLoop ?
                                'Loop the pattern until stopped (on) - for every pattern of this song' :
                                'Loop the pattern until stopped (off) - for every pattern of this song'"
                              :class="['music-flat-icon-btn', 'music-icon-btn-size',
                                {'music-icon-btn-active': song.patternPreviewLoop}]"
                              @click="() => handleToggleLoopPattern(song)"
                            >
                              <v-icon small>{{ song.patternPreviewLoop ? 'mdi-repeat' : 'mdi-repeat-off' }}</v-icon>
                            </v-btn>
                            <v-btn
                              icon
                              small
                              title="Stop the song or pattern playing (Shift+Space)"
                              class="music-flat-icon-btn music-icon-btn-size"
                              @click="handleStop"
                            >
                              <v-icon>mdi-stop</v-icon>
                            </v-btn>
                            <v-btn
                              icon
                              small
                              :title="playingPatternId === activePattern(song).id ? 'Playing...' : 'Play only this pattern, every instrument of it (Shift+Space)'"
                              :class="['music-flat-icon-btn', 'music-icon-btn-size',
                                {'music-icon-btn-active': playingPatternId === activePattern(song).id}]"
                              @click="() => handlePlayPattern(song, activePattern(song))"
                            >
                              <v-icon>{{ playingPatternId === activePattern(song).id ? 'mdi-volume-high' : 'mdi-play' }}</v-icon>
                            </v-btn>
                          </div>
                        </div>
                      </div>

                      <div class="piano-roll-wrapper" v-if="pianoRollReady && activePattern(song).tracks.length">
                      <div
                        class="piano-roll-height-resize-handle"
                        title="Drag to resize the pitch grid"
                        @mousedown.prevent="startPianoRollResizeTop"
                      />
                      <div
                        v-roll-inserted="scrollRollToMiddleC"
                        class="piano-roll-scroll"
                        :data-slices="refreshSliceGrid()"
                        :style="{maxHeight: `${pianoRollHeight}px`}"
                        @scroll="(event) => handlePianoRollScroll(song, event)"
                      >
                        <div class="piano-roll-step-header">
                          <div class="piano-roll-label-spacer" />
                          <div
                            v-for="stepIndex in maxPatternSteps"
                            v-bind:key="stepIndex"
                            class="piano-roll-step-number"
                            :class="{'piano-roll-step-number-disabled': stepIndex - 1 >= stepsFor(activePattern(song))}"
                            :style="[rulerCellStyle(activePattern(song), stepIndex - 1), {flex: `0 0 ${cellWidthPx()}px`}]"
                            :title="stepIndex - 1 >= stepsFor(activePattern(song)) ? undefined :
                              'Set the playhead here - seeks immediately if already playing, ' +
                              'otherwise Play will start from here next'"
                            @click="(event) => stepIndex - 1 < stepsFor(activePattern(song)) &&
                              handleSeekToStep(song, activePattern(song), stepIndex - 1, event)"
                            @mousemove="(event) => stepIndex - 1 < stepsFor(activePattern(song)) &&
                              handleSeekHover(activePattern(song), stepIndex - 1, event)"
                            @mouseleave="handleSeekHoverLeave"
                          >{{ stepIndex }}</div>
                        </div>

                        <!-- Only the rows in view and some around them are drawn (see ROLL_EXTRA_ROWS); the padding is the others. -->
                        <div class="piano-roll" :style="rollPaddingStyle(activePattern(song))">
                          <div
                            v-for="row in rollRows(activePattern(song))"
                            v-bind:key="row.midi"
                            class="piano-roll-row"
                          >
                            <div
                              class="piano-roll-label"
                              :class="{'piano-roll-label-black-key': isBlackKeyRow(row),
                                'piano-roll-label-row-unavailable': labelRowUnavailable(activePattern(song), row),
                                'piano-roll-label-midi-miss': midiMissRows[row.midi]}"
                            >{{ row.label }}</div>
                            <div
                              v-for="stepIndex in stepsFor(activePattern(song))"
                              v-bind:key="stepIndex"
                              class="piano-roll-cell"
                              :style="[patternCellStyle(song, activePattern(song), row, stepIndex - 1), {flex: `0 0 ${cellWidthPx()}px`}]"
                              :class="[patternCellClasses(activePattern(song), row, stepIndex - 1, stepsFor(activePattern(song))),
                                {'piano-roll-cell-move-cursor': pianoRollTool === 'move',
                                  'piano-roll-cell-select-cursor': pianoRollTool === 'select'}]"
                              :title="patternCellTitle(activePattern(song), row, stepIndex - 1, stepsFor(activePattern(song)))"
                              @click="(event) => handlePatternCellClick(song, activePattern(song), row, stepIndex - 1, stepsFor(activePattern(song)), event)"
                              @dblclick="(event) => handleCellDoubleClick(song, activePattern(song), row, stepIndex - 1, stepsFor(activePattern(song)), event)"
                              @mousedown="(event) => handleCellMouseDown(song, activePattern(song), row, stepIndex - 1, stepsFor(activePattern(song)), event)"
                              @mousemove="(event) => handleCellHover(activePattern(song), row, stepIndex - 1, stepsFor(activePattern(song)), event)"
                              @mouseleave="handleCellLeave"
                            >
                              <div
                                v-for="note in activeTrackTextNotes(activePattern(song), row, stepIndex - 1)"
                                v-bind:key="`text${note.step}`"
                                class="piano-roll-note-text"
                                :style="{left: `${((note.step % LENGTH_UNITS_PER_STEP) / LENGTH_UNITS_PER_STEP) * 100}%`}"
                              >{{ plainNoteText(note.text) }}</div>
                              <div
                                v-for="note in activeTrackNoteTips(activePattern(song), row, stepIndex - 1)"
                                v-bind:key="note.step"
                                class="piano-roll-resize-handle"
                                :style="{left: `calc(${noteEndFraction(note, stepIndex - 1) * 100}% - 3px)`}"
                                @click.stop
                                @mousedown.stop.prevent="
                                  (event) => startResize(activePattern(song), activeTrackFor(activePattern(song)),
                                    note, stepsFor(activePattern(song)), event)"
                              />
                            </div>
                            <!-- The steps past the pattern's length are one box (a cell each for thousands of them made a change of the length wait for all of them to draw again). -->
                            <div
                              v-if="stepsFor(activePattern(song)) < maxPatternSteps"
                              class="piano-roll-cell piano-roll-cell-length-disabled piano-roll-cell-filler"
                              :style="fillerStyle(activePattern(song))"
                            />
                          </div>
                          <!-- After the rows, so they keep their odd and even places (their shading follows it). -->
                          <div class="piano-roll-hover-preview" />
                        </div>
                      </div>

                      <!-- Live preview of the Select tool's in-progress
                           drag (see marqueeSelecting/handleMarqueeSelectMove) -
                           position: fixed (see its CSS) sized directly off
                           the drag's raw clientX/clientY corners, so it needs
                           no container-relative math at all; the actual
                           selection itself is only computed once on mouseup
                           (stopMarqueeSelect). -->
                      <div
                        v-if="marqueeSelecting"
                        class="piano-roll-marquee-box"
                        :style="marqueeBoxStyle(marqueeSelecting)"
                      />

                      <div
                        class="piano-roll-height-resize-handle"
                        title="Drag to resize the pitch grid"
                        @mousedown.prevent="startPianoRollResize"
                      />

                      <div class="piano-roll-volume-scroll">
                        <div class="piano-roll-row piano-roll-volume-row">
                          <div class="piano-roll-label piano-roll-volume-label">Vol</div>
                          <div
                            v-for="stepIndex in maxPatternSteps"
                            v-bind:key="stepIndex"
                            class="piano-roll-volume-cell"
                            :class="{'piano-roll-volume-cell-continuation':
                              volumeCellIsContinuation(activePattern(song), stepIndex - 1)}"
                            :style="{flex: `0 0 ${cellWidthPx()}px`, height: `${volumeRowHeight}px`}"
                          >
                            <div
                              v-for="ghost in otherTrackVolumeBars(activePattern(song), stepIndex - 1)"
                              v-bind:key="ghost.key"
                              class="piano-roll-volume-bar piano-roll-volume-bar-ghost"
                              :style="ghost.style"
                            />
                            <div
                              v-for="note in volumeBarNotesAt(activePattern(song), stepIndex - 1)"
                              v-bind:key="note.step"
                              class="piano-roll-volume-bar"
                              :style="volumeBarStyleFor(note, activePattern(song), stepIndex - 1)"
                              :title="'Drag to change this note\'s volume (' +
                                noteVolumePercent(note, activePattern(song)) +
                                '% of the instrument\'s base volume, for just this note)'"
                            >
                              <div
                                class="piano-roll-volume-handle"
                                @mousedown="(event) => handleVolumeBarPointerDown(note, activePattern(song), event)"
                              />
                              <input
                                v-if="noteStartStep(note) === stepIndex - 1 && volumeNumberFits(note, activePattern(song))"
                                type="number"
                                class="piano-roll-volume-value"
                                :value="noteVolumePercent(note, activePattern(song))"
                                title="This note's volume, as a percentage of the instrument's base volume"
                                min="0"
                                @click.stop
                                @mousedown.stop
                                @change="(event) => handleVolumePercentChange(note, activePattern(song), event)"
                              />
                            </div>
                          </div>
                        </div>
                        <div
                          class="piano-roll-volume-resize-handle"
                          title="Drag to resize the volume row"
                          @mousedown.prevent="startVolumeRowResize"
                        />
                      </div>
                      </div>
                    </v-card-text>
                  </div>
                  </template>
                </v-card-text>
          </div>
        </template>
      </v-card-text>
    </v-card>

    <!-- A MIDI file read into a song (see handleImportSongMidi): a new song or the song shown, and the channel and instrument of each of its tracks. -->
    <v-dialog :value="!!midiImport" width="640" @input="(open) => { if (!open) midiImport = null; }">
      <v-card v-if="midiImport">
        <v-card-title>Import MIDI file<template v-if="midiImport.name">: {{ midiImport.name }}</template></v-card-title>
        <v-card-text>
          <template v-if="midiImport.sources.length">
            <v-radio-group v-model="midiImport.mode" row dense hide-details class="mt-0">
              <v-radio label="New song" value="new" />
              <v-radio label="Replace the current song" value="replace" :disabled="!activeSong()" />
            </v-radio-group>
            <div class="midi-import-info">
              Tempo {{ Math.round(midiImport.tempo) }} BPM. A channel plays one note at a time: where notes sound together the highest is kept. A note an
              instrument cannot play is moved an octave (or to its nearest note); the notes go on the note duration snap.
            </div>
            <div v-for="source in midiImport.sources" :key="source.key" class="midi-import-row">
              <div class="midi-import-name" :title="`Track ${source.track + 1}, MIDI channel ${source.channel + 1}`">
                {{ source.name }} <span class="midi-import-count">(ch {{ source.channel + 1 }}, {{ source.notes.length }} notes)</span>
              </div>
              <v-select
                dense
                hide-details
                label="Channel"
                class="midi-import-channel"
                :items="midiImportChannelItems()"
                v-model="midiImport.choices[source.key].channel"
              />
              <v-select
                dense
                hide-details
                label="Instrument"
                class="midi-import-instrument"
                :items="midiImportInstrumentItems()"
                v-model="midiImport.choices[source.key].soundEffectId"
              />
            </div>
          </template>
          <div v-if="midiImport.error" class="midi-import-error">{{ midiImport.error }}</div>
        </v-card-text>
        <v-card-actions>
          <v-spacer></v-spacer>
          <v-btn small @click="midiImport = null">Cancel</v-btn>
          <v-btn color="primary" text :disabled="!midiImport.sources.length" @click="handleApplyMidiImport">Import</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <!-- The text of a note of a voice instrument (double-click the note): it says it at its pitch. -->
    <v-dialog v-model="noteTextOpen" width="480">
      <v-card>
        <v-card-title>Words of the note</v-card-title>
        <v-card-text>
          <v-textarea
            ref="noteTextField"
            v-model="noteTextDraft"
            label="Text"
            rows="2"
            auto-grow
            autofocus
            hide-details
            @keydown.ctrl.enter="handleSaveNoteText"
          />
          <div class="note-text-commands">
            <span class="note-text-commands-label">Insert</span>
            <v-btn
              v-for="command in speechCommands"
              :key="command.text"
              x-small
              depressed
              class="voice-dictionary-command note-text-command"
              :title="command.title"
              @mousedown.prevent
              @click="() => handleInsertNoteCommand(command.text)"
            >
              {{ command.text }}
            </v-btn>
          </div>
          <div v-if="noteTextInfo.words" class="note-text-info">{{ noteTextInfo.words }}</div>
          <div class="note-text-info">{{ noteTextInfo.pitch }}<template v-if="noteTextInfo.time"> {{ noteTextInfo.time }}</template></div>
        </v-card-text>
        <v-card-actions>
          <v-btn small :disabled="!noteTextDraft.trim()" @click="handleSayNoteText">Say it</v-btn>
          <v-spacer></v-spacer>
          <v-btn small @click="noteTextOpen = false">Cancel</v-btn>
          <v-btn color="primary" text @click="handleSaveNoteText">Save</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </div>
</template>
<script>
import {
  computed, defineComponent, getCurrentInstance, nextTick, onBeforeMount, onBeforeUnmount, onBeforeUpdate, onMounted, onUpdated, ref, watch,
} from '@vue/composition-api';
import Vue from 'vue';
import {watchDeep} from '../hooks/watch-deep';
import {saveAs} from 'file-saver';
import {songToMidi, parseMidi, midiSongParts} from '../utils/midi-file';
import {max} from 'lodash';

import DimControls from '../components/DimControls.vue';
import ConfirmDeleteMenu from '../components/ConfirmDeleteMenu.vue';
import GraphicBytes from '../components/GraphicBytes.vue';
import {useMeasuredGraphicBytes} from '../utils/graphic-bytes';
import {songNoteDataBytesEstimate} from '../generators/bbasic/music';
import {avoxEffectBytes} from '../utils/speakjet';
import {speakBytes, speechSeconds, stopSpeech, warmSpeech} from '../utils/speech-preview';
import {isVoiceInstrument, notePitchControl, noteSpeechBytes, noteSpeechWords, SPEECH_COMMANDS} from '../utils/note-speech';
import {processTextStringsStorageDefaults} from '../blocks/text-strings';
import {useCollapsedIds} from '../hooks/collapse';
import {removeCards} from '../utils/card-refs';
import {recordReorder, sameItems} from '../hooks/reorder-history';
import {newestSteps} from '../hooks/undo-limit';
import {canRedoReorder, canUndoReorder, noteEdit, settleEdits, tryRedoReorder, tryUndoReorder} from '../hooks/reorder-history';
import {useMusicEditorActiveState, usePlaybackStatusState} from '../hooks/music-editor-state';
import {ensureAtariVoxOn, useConfigurationStorage, useSongsStorage, useTextStringsStorage,
  useSoundEffectsStorage, loadMutedMusicTrackIds, loadSoloedMusicTrackIds, MUTED_MUSIC_TRACKS_KEY,
  SOLOED_MUSIC_TRACKS_KEY, isMusicTrackMuted, useDarkModeStorage} from '../hooks/project';
import {
  clampPatternSteps, clampTempo, DEFAULT_PATTERN_STEPS, DEFAULT_SONGS, DEFAULT_TEMPO, DURATION_SUBDIVISION_OPTIONS,
  LANE_CHANNEL, LENGTH_UNITS_PER_STEP, MAX_PATTERN_STEPS, MAX_TEMPO, MIN_PATTERN_STEPS, MIN_TEMPO, normalizeSequenceGroups, songClips, patternSongSteps,
  processSongsStorageDefaults,
} from '../blocks/music';
import {processSoundEffectsStorageDefaults} from '../blocks/soundfx';
import {channelOptions} from '../blocks/sound';
import {getDateInfix} from '../utils/date';
import {openFileDialog} from '../utils/file';
import {audfByMidiForAudc, getCanonicalNoteRows, noteAudv, soundHasTunableNotes, RAW_FREQUENCY_ROWS,
  rawFrequencyOf, voiceNoteRows, VOICE_NOTE_MIN_MIDI, VOICE_NOTE_MAX_MIDI} from '../utils/music-notes';
import {effectiveTempo, getPlaybackHead, getSongPlaybackStep, playPattern, playSequence, previewPatternNote, setTrackMuted,
  stopPatternPlayback, stopPreviewNote} from '../utils/music-playback';
import {getAudioContext, peekAudioContext} from '../utils/sound-preview';
import {midiSupported, startMidiInput} from '../utils/midi-input';
import {autoInstrumentColor, instrumentColorFor, isLightColor,
  mixColorWithWhite, mixColorWithTransparent} from '../utils/instrument-colors';
import {REDO_TITLE, UNDO_TITLE, undoRedoKind} from '../utils/undo-hotkey';
import {appVersionField} from '../utils/app-version';
import {dpcSettings} from '../utils/chip-settings';

// The piano roll's  zoom range (25%-1600%) goes well past the shared
// hooks/zoom.js's  discrete ZOOM_LEVELS (used by the sprite/background/
// score editors, capped at 400%) - a plain continuous slider here instead,
// stored separately so it doesn't disturb those editors'  zoom levels.
const PIANO_ROLL_ZOOM_KEY = 'vcs-game-maker.zoom.music-piano-roll';
const clampPianoRollZoom = (value) => (Number.isFinite(value) ? Math.min(16, Math.max(0.25, value)) : 1);

// The volume row's  height (see .piano-roll-volume-cell) - draggable via
// its  resize handle (handleVolumeRowResizeMove below), same idea as the
// piano roll's  horizontal zoom just above, just for this row's vertical
// size instead. Stored separately (shared-across-every-song
// scope) rather than folded into pianoRollZoom - zooming the pitch grid and
// resizing this row are independent adjustments, a project with a lot of
// fine per-note volume automation wants this tall regardless of whatever
// horizontal zoom the pitch grid above it happens to be at right now.
// 64 (the old fixed CSS height) is the default floor; the max is generous
// enough for fine per-note volume work without letting one drag make the
// row absurdly, unusably tall.
const VOLUME_ROW_HEIGHT_KEY = 'vcs-game-maker.music-piano-roll.volume-row-height';
const VOLUME_ROW_HEIGHT_MIN = 64;
const VOLUME_ROW_HEIGHT_MAX = 320;
const clampVolumeRowHeight = (value) =>
  (Number.isFinite(value) ? Math.min(VOLUME_ROW_HEIGHT_MAX, Math.max(VOLUME_ROW_HEIGHT_MIN, value)) :
    VOLUME_ROW_HEIGHT_MIN);

// Same idea as VOLUME_ROW_HEIGHT_KEY just above, for the pitch grid's
// height instead - previously a flat, un-resizable 340px (.piano-roll-
// scroll's old max-height). 340 is kept as the default so existing
// projects/sessions open at the exact same height as before until the user
// actually drags the new handle between it and the volume row.
const PIANO_ROLL_HEIGHT_KEY = 'vcs-game-maker.music-piano-roll.pitch-grid-height';
const PIANO_ROLL_HEIGHT_MIN = 120;
const PIANO_ROLL_HEIGHT_MAX = 800;
const PIANO_ROLL_HEIGHT_DEFAULT = 340;
const clampPianoRollHeight = (value) =>
  (Number.isFinite(value) ? Math.min(PIANO_ROLL_HEIGHT_MAX, Math.max(PIANO_ROLL_HEIGHT_MIN, value)) :
    PIANO_ROLL_HEIGHT_DEFAULT);

// Which instrument rows are muted/soloed for pattern/song preview playback -
// a view preference (see mutedTrackIds/soloedTrackIds below), but one that
// should survive navigating away to another tab and back, not just reset
// silently. Loading/keys/the effective-mute formula (isTrackMuted below)
// now live in hooks/project.js, shared with generators/bbasic/music.js so
// the compiled ROM honors the exact same mute/solo state as this tab's
// preview - see isMusicTrackMuted's  comment there.

// The only "row" an untunable instrument (see utils/music-notes.js) ever
// gets - it has no clean pitch to offer a real piano roll for, just an
// on/off hit per note event.
const HIT_ROW = [{midi: 'hit', label: 'Hit'}];
// Below the Hit row: a row for each frequency (see RAW_FREQUENCY_ROWS in utils/music-notes.js), for a sound type with no in-tune notes.
const FREQUENCY_ROWS = RAW_FREQUENCY_ROWS;

// Every row of the piano roll (the rows drawn are taken from it, see
// shownNoteRows) - hoisted to module scope so the Move tool's
// drag logic can look up a row by index/offset too, not just render them.
// The pitched rows depend on the kernel (see getCanonicalNoteRows), so this is read when needed, not kept.
let sharedNoteRowsCache = {source: null, rows: [...HIT_ROW, ...FREQUENCY_ROWS]};
// The rows of a voice instrument (see voiceNoteRows) are among them while the project has one (set by the editor, see shownNoteRows below).
let voiceRowsWanted = false;
const currentSharedNoteRows = () => {
  const canonical = getCanonicalNoteRows();
  const key = voiceRowsWanted ? 'voice' : '';
  if (sharedNoteRowsCache.source !== canonical || sharedNoteRowsCache.key !== key) {
    let source = canonical;
    if (voiceRowsWanted) {
      const have = new Set(canonical.map((row) => row.midi));
      source = [...canonical, ...voiceNoteRows().filter((row) => !have.has(row.midi))].sort((a, b) => b.midi - a.midi);
    }
    sharedNoteRowsCache = {source: canonical, key, rows: [...source, ...HIT_ROW, ...FREQUENCY_ROWS]};
  }
  return sharedNoteRowsCache.rows;
};
// .piano-roll-cell's fixed CSS height (see its rule further down) -
// duplicated here as a named constant (not read from the DOM) since the
// Move tool's vertical drag needs to convert a pixel Y-delta into a row
// count entirely in JS, and this value never actually changes (unlike the
// pattern's per-step width, which DOES scale with pianoRollZoom and so
// has to come from cellWidthPx() instead).
const PIANO_ROLL_ROW_HEIGHT_PX = 20;

// The piano roll only zooms horizontally (steps get wider) - there's no
// vertical zoom, so this is the step width at 100% zoom; multiply by the
// current zoom factor (see pianoRollZoom below) to get the actual width.
const PIANO_ROLL_CELL_WIDTH_BASE = 28;
// Matches .piano-roll-label-spacer/.piano-roll-label's  flex-basis -
// the row-label column's width doesn't scale with zoom, so it has to be
// subtracted before dividing the remaining space among this pattern's
// steps (see handleFitZoom). Wide enough for a black-key row's  combined
// "C#4/Db4"-style label (see noteLabel in utils/music-notes.js) - a natural
// note's  shorter single-name label ("C4") fits with room to spare.
// Sized generously past the widest real label (measured ~50px) rather than
// exactly to it - flex-shrink:0 on both rules means actual content wider
// than this basis would grow the column anyway (each .piano-roll-row is its
// independent flex container, so a mix of over- and under-width rows
// breaks the grid's  column alignment down the page - a real, visible
// bug this fixes).
const PIANO_ROLL_LABEL_WIDTH = 58;

// Every new instrument row plays on the channel of the playlist lane its pattern's clip is on (Any (lane)), so where a pattern plays is
// set by its clip; its Channel dropdown can still set a channel for the row.
const emptyTrack = (id, soundEffectId, channel = LANE_CHANNEL) => ({
  id,
  soundEffectId,
  channel,
  notes: [],
});

// The piano roll opens with middle C (C4, or the shown row nearest to it) in the middle of its view. It opened at its top row (B8), far
// above the notes of most songs.
const MIDDLE_C = 60;
const middleCRowIndex = (rows) => {
  let nearest = -1;
  let nearestDistance = Infinity;
  rows.forEach((row, index) => {
    if (typeof row.midi !== 'number') return;
    const distance = Math.abs(row.midi - MIDDLE_C);
    if (distance < nearestDistance) {
      nearest = index;
      nearestDistance = distance;
    }
  });
  return Math.max(0, nearest);
};
// The piano roll draws the rows in its view and this many above and below (the rest are space of the same height): a pattern of 64 steps
// has over a hundred rows, 6500 cells, and drawing them all made the Pattern Editor slow to open and every redraw slow. The rows drawn
// change when the view is scrolled past them.
const ROLL_EXTRA_ROWS = 16;

export default defineComponent({
  components: {ConfirmDeleteMenu, DimControls, GraphicBytes},
  directives: {
    // On the piano roll's scrolling box: the function given runs each time one is put in the page (the Pattern Editor opened, another
    // song shown), straight away: it is in the page with its size, and the check of the rows drawn after the render (see onUpdated) then
    // finds them in view (a frame later it drew the rows at the top first, then the ones at middle C).
    rollInserted: {
      inserted(el, binding) {
        binding.value(el);
      },
    },
  },
  setup() {
    const songsStorage = useSongsStorage();
    const darkModeStorage = useDarkModeStorage();
    const soundEffectsStorage = useSoundEffectsStorage();
    const configurationStorage = useConfigurationStorage();
    const pianoRollZoomStored = ref(clampPianoRollZoom(parseFloat(localStorage.getItem(PIANO_ROLL_ZOOM_KEY))));
    const pianoRollZoom = computed({
      get: () => pianoRollZoomStored.value,
      set(value) {
        const zoom = clampPianoRollZoom(value);
        pianoRollZoomStored.value = zoom;
        localStorage.setItem(PIANO_ROLL_ZOOM_KEY, String(zoom));
      },
    });

    const volumeRowHeightStored = ref(
        clampVolumeRowHeight(parseFloat(localStorage.getItem(VOLUME_ROW_HEIGHT_KEY))));
    const volumeRowHeight = computed({
      get: () => volumeRowHeightStored.value,
      set(value) {
        const height = clampVolumeRowHeight(value);
        volumeRowHeightStored.value = height;
        localStorage.setItem(VOLUME_ROW_HEIGHT_KEY, String(height));
      },
    });

    // Drag-to-resize for the volume row's  handle (see
    // .piano-roll-volume-resize-handle in the template) - same
    // mousedown/mousemove/mouseup-on-window shape as startResize/
    // handleResizeMove below (a note's  length handle), just tracking
    // one ref instead of mutating a note, and with no "overlapping note"
    // concerns to speak of.
    const volumeRowResizing = ref(null);
    const handleVolumeRowResizeMove = (event) => {
      if (!volumeRowResizing.value) return;
      const {startClientY, startHeight} = volumeRowResizing.value;
      volumeRowHeight.value = startHeight + (event.clientY - startClientY);
    };
    const stopVolumeRowResize = () => {
      volumeRowResizing.value = null;
      window.removeEventListener('mousemove', handleVolumeRowResizeMove);
      window.removeEventListener('mouseup', stopVolumeRowResize);
    };
    const startVolumeRowResize = (event) => {
      volumeRowResizing.value = {startClientY: event.clientY, startHeight: volumeRowHeight.value};
      window.addEventListener('mousemove', handleVolumeRowResizeMove);
      window.addEventListener('mouseup', stopVolumeRowResize);
    };

    const pianoRollHeightStored = ref(
        clampPianoRollHeight(parseFloat(localStorage.getItem(PIANO_ROLL_HEIGHT_KEY))));
    const pianoRollHeight = computed({
      get: () => pianoRollHeightStored.value,
      set(value) {
        const height = clampPianoRollHeight(value);
        pianoRollHeightStored.value = height;
        localStorage.setItem(PIANO_ROLL_HEIGHT_KEY, String(height));
      },
    });

    // Drag-to-resize for the pitch grid's handle, sitting on the same
    // boundary line as the volume row's handle just above (the top edge of
    // the volume row IS the bottom edge of the pitch grid) - same shape as
    // startVolumeRowResize/handleVolumeRowResizeMove, just growing the
    // pitch grid instead of the volume row when dragged down.
    const pianoRollResizing = ref(null);
    const handlePianoRollResizeMove = (event) => {
      if (!pianoRollResizing.value) return;
      const {startClientY, startHeight, sign} = pianoRollResizing.value;
      pianoRollHeight.value = startHeight + sign * (event.clientY - startClientY);
    };
    const stopPianoRollResize = () => {
      pianoRollResizing.value = null;
      window.removeEventListener('mousemove', handlePianoRollResizeMove);
      window.removeEventListener('mouseup', stopPianoRollResize);
    };
    const startPianoRollResize = (event) => {
      pianoRollResizing.value = {startClientY: event.clientY, startHeight: pianoRollHeight.value, sign: 1};
      window.addEventListener('mousemove', handlePianoRollResizeMove);
      window.addEventListener('mouseup', stopPianoRollResize);
    };
    // Same drag, from the grid's TOP edge instead of its bottom one - sign
    // is flipped (dragging UP, a negative clientY delta, has to GROW the
    // grid here, the opposite of the bottom handle) since this handle sits
    // above the content instead of below it.
    const startPianoRollResizeTop = (event) => {
      pianoRollResizing.value = {startClientY: event.clientY, startHeight: pianoRollHeight.value, sign: -1};
      window.addEventListener('mousemove', handlePianoRollResizeMove);
      window.addEventListener('mouseup', stopPianoRollResize);
    };

    // A fixed multiplicative step (not a fixed percentage-point step, the
    // way hooks/zoom.js's  discrete ZOOM_LEVELS effectively are) - this
    // slider's  range (25%-1600%, a 64x span, see clampPianoRollZoom)
    // is far too wide for a flat +25-point step to feel usable at either
    // end: fine-grained down near 25%, but would take dozens of clicks to
    // reach 1600%. Clamped by pianoRollZoom's  setter above either way.
    const stepPianoRollZoom = (direction) => {
      pianoRollZoom.value = direction > 0 ? pianoRollZoom.value * 1.25 : pianoRollZoom.value / 1.25;
    };
    // The step width 100% zoom itself means - always recalibrated (see
    // recalculateFitBaseWidth) to whatever width makes the CURRENT pattern's
    // steps exactly fill the visible area, so 100% always reads as "fit
    // to this pattern's Length" rather than some arbitrary fixed pixel size
    // - the slider still zooms in/out relative to that baseline exactly like
    // it would against a fixed one. Starts at the plain default
    // (PIANO_ROLL_CELL_WIDTH_BASE) before the first measurement lands.
    const pianoRollBaseWidth = ref(PIANO_ROLL_CELL_WIDTH_BASE);
    const cellWidthPx = () => pianoRollBaseWidth.value * pianoRollZoom.value;

    // Finds this song's  piano-roll-scroll via its data-song-id (see the
    // v-list-item above) rather than a v-for template ref - Vue 2's
    // function-ref support for an inline arrow expression inside v-for
    // wasn't reliably populating $refs - and re-measures its width against
    // the pattern's current step count. Called whenever that width could
    // have changed: Length (steps) edits, switching which pattern is being
    // edited, and the explicit Fit button.
    const recalculateFitBaseWidth = (song, pattern) => {
      const el = document.querySelector(`[data-song-id="${song.id}"] .piano-roll-scroll`);
      if (!el) {
        pianoRollBaseWidth.value = PIANO_ROLL_CELL_WIDTH_BASE;
        return;
      }
      const stepCount = stepsFor(pattern) || 1;
      // (Never wider than the box that holds it: while the page is still being laid out the scrolling element can be as wide as its content.)
      const holder = el.parentElement;
      const availableWidth = Math.min(el.clientWidth, holder ? holder.clientWidth : el.clientWidth) - PIANO_ROLL_LABEL_WIDTH;
      pianoRollBaseWidth.value = Math.max(1, availableWidth / stepCount);
    };

    // Keeps the volume row's  horizontal position matching the main
    // grid's - they're two separate scrollable elements now (see the
    // template's .piano-roll-scroll/.piano-roll-volume-scroll split),
    // not one shared scroll container, specifically so the grid's
    // native scrollbar renders at ITS bottom edge (right above the
    // volume row) instead of below everything, including the volume row
    // itself. Same data-song-id lookup technique as
    // recalculateFitBaseWidth above, for the same reason (a v-for'd
    // template ref isn't reliable here). The volume strip's
    // overflow is hidden (see its  CSS), not auto/scroll - it never
    // shows its  scrollbar or accepts direct dragging, purely mirrors
    // whatever this one-way sync sets.
    const handlePianoRollScroll = (song, event) => {
      const volumeScrollEl = document.querySelector(`[data-song-id="${song.id}"] .piano-roll-volume-scroll`);
      if (volumeScrollEl) volumeScrollEl.scrollLeft = event.target.scrollLeft;
      const pattern = activePattern(song);
      if (pattern) updateRollWindow(pattern, event.target);
    };

    // The rows of the piano roll shown for a pattern (a voice instrument's rows are only the ones the chip can say), once a render.
    const shownNoteRows = (pattern) => {
      let rows = renderCache.shownRows.get(pattern);
      if (!rows) {
        // (The rows of a voice instrument are among them while the project has one; read here, in the render, so a new voice instrument
        // draws them.)
        voiceRowsWanted = soundEffects().some(isVoiceInstrument);
        rows = currentSharedNoteRows().filter((row) => !rowHiddenForVoice(pattern, row));
        renderCache.shownRows.set(pattern, rows);
      }
      return rows;
    };
    // The rows drawn (see ROLL_EXTRA_ROWS), as places in shownNoteRows: from first (always even, so the rows keep their odd and even
    // shading) to before last. Null until the view is first measured: then the rows around middle C, where the roll opens.
    const rollWindow = ref(null);
    const resolvedRollWindow = (rows) => {
      let {first, last} = rollWindow.value || {};
      if (first === undefined) {
        const span = Math.ceil(pianoRollHeight.value / PIANO_ROLL_ROW_HEIGHT_PX) + 2 * ROLL_EXTRA_ROWS;
        first = middleCRowIndex(rows) - Math.floor(span / 2);
        last = first + span;
      }
      first = Math.max(0, Math.min(first, rows.length));
      first -= first % 2;
      return {first, last: Math.max(first, Math.min(last, rows.length))};
    };
    const rollRows = (pattern) => {
      const rows = shownNoteRows(pattern);
      const {first, last} = resolvedRollWindow(rows);
      return rows.slice(first, last);
    };
    // The space of the rows not drawn, above and below.
    const rollPaddingStyle = (pattern) => {
      const rows = shownNoteRows(pattern);
      const {first, last} = resolvedRollWindow(rows);
      return {paddingTop: `${first * PIANO_ROLL_ROW_HEIGHT_PX}px`, paddingBottom: `${(rows.length - last) * PIANO_ROLL_ROW_HEIGHT_PX}px`};
    };
    const rollHeaderHeight = (scroller) => {
      const header = scroller.querySelector('.piano-roll-step-header');
      return header ? header.offsetHeight : 0;
    };
    // Draws other rows when the ones in view are not all drawn (scrolled, the roll made taller, fewer rows shown).
    const updateRollWindow = (pattern, scroller) => {
      const rows = shownNoteRows(pattern);
      const top = Math.max(0, scroller.scrollTop - rollHeaderHeight(scroller));
      const firstInView = Math.floor(top / PIANO_ROLL_ROW_HEIGHT_PX);
      const lastInView = Math.min(rows.length, Math.ceil((top + scroller.clientHeight) / PIANO_ROLL_ROW_HEIGHT_PX));
      const {first, last} = resolvedRollWindow(rows);
      if (firstInView >= first && lastInView <= last) return;
      const newFirst = Math.max(0, firstInView - ROLL_EXTRA_ROWS);
      rollWindow.value = {first: newFirst - (newFirst % 2), last: lastInView + ROLL_EXTRA_ROWS};
    };
    // The pattern a piano roll shows (from its song's data-song-id, see recalculateFitBaseWidth).
    const rollPatternOf = (scroller) => {
      const holder = scroller.closest('[data-song-id]');
      const song = holder && state.value.songs.find(({id}) => `${id}` === holder.getAttribute('data-song-id'));
      return song && activePattern(song);
    };
    const scrollRollToMiddleC = (scroller) => {
      const pattern = rollPatternOf(scroller);
      if (!pattern) return;
      const headerHeight = rollHeaderHeight(scroller);
      const top = middleCRowIndex(shownNoteRows(pattern)) * PIANO_ROLL_ROW_HEIGHT_PX;
      scroller.scrollTop = Math.max(0, top - (scroller.clientHeight - headerHeight - PIANO_ROLL_ROW_HEIGHT_PX) / 2);
      updateRollWindow(pattern, scroller);
    };
    const handleFitZoom = (song, pattern) => {
      recalculateFitBaseWidth(song, pattern);
      pianoRollZoom.value = 1;
    };
    // Fits the zoom to the pattern's length as soon as its piano roll is in the page with a width. Right after the tab opens, or a song is
    // switched, the roll is not drawn yet (or has no width yet), so a measurement taken at that moment would be of nothing and the zoom would
    // stay at whatever it was left at; this waits for the roll and then fits. A newer request (another song, or the tab closing) cancels it.
    let fitZoomRequest = 0;
    const fitZoomWhenShown = (songId) => {
      const request = ++fitZoomRequest;
      let frames = 0;
      const attempt = () => {
        if (request !== fitZoomRequest) return;
        const song = state.value.songs.find(({id}) => id === songId);
        const pattern = song && activePattern(song);
        if (!pattern) return;
        const el = document.querySelector(`[data-song-id="${songId}"] .piano-roll-scroll`);
        // (Once the scrolling element is no wider than the box that holds it, it has been laid out.)
        if (el && el.clientWidth > PIANO_ROLL_LABEL_WIDTH && (!el.parentElement || el.clientWidth <= el.parentElement.clientWidth)) {
          handleFitZoom(song, pattern);
          return;
        }
        if (++frames < 180) requestAnimationFrame(attempt);
      };
      nextTick(() => requestAnimationFrame(attempt));
    };


    const state = computed({
      get() {
        try {
          return processSongsStorageDefaults(songsStorage);
        } catch (e) {
          console.error('Error loading songs from local storage', e);
          return DEFAULT_SONGS;
        }
      },
      set(newState) {
        songsStorage.value = newState;
      },
    });

    // Plain functions, not computed()s - matches activePattern etc. below:
    // soundEffectsStorage is a plain mutable object shared with (and edited
    // on) the separate Sound tab, whose edits go through the exact same
    // "mutate in place, then reassign the same object reference" pattern as
    // this file's  handleChildChange - a computed() here would go stale
    // the moment the Sound tab changed anything, since Vue's ref reactivity
    // skips notifying dependents when a ref is set to a value that's
    // reference-equal to what it already held.
    // Values the piano roll would otherwise recompute for every one of its
    // (thousands of) cells, kept for the length of one render: the cache is
    // emptied before each re-render, so it is rebuilt from the current data
    // inside that render, where Vue tracks what it reads. Rendering one cell
    // used to cost about a millisecond, and playback re-renders the roll
    // many times a second to move the playhead - that froze the tab and then
    // crashed it once memory ran out.
    const newRenderCache = () => ({
      soundEffectsById: null, instrumentColors: new WeakMap(), cellNotes: new WeakMap(), blockedRanges: new Map(),
      volumeNotes: new WeakMap(), activeNotes: new WeakMap(), otherVolumeBars: new WeakMap(), shownRows: new WeakMap(),
      // Kept only while the render runs (see renderMemo): the pattern shown, the selected instrument, the snap and each instrument's notes
      // by step, which every cell reads several times.
      live: false, activePattern: new Map(), activeTrack: new WeakMap(), sliceUnits: null, notesByStep: new WeakMap(),
    });
    let renderCache = newRenderCache();
    // The answer of make() for key, worked out once a render while the render runs; outside it (a click, a drag) every time, as the data
    // can have changed since the render.
    const renderMemo = (map, key, make) => {
      if (!renderCache.live) return make();
      let value = map.get(key);
      if (value === undefined) {
        value = make();
        map.set(key, value);
      }
      return value;
    };

    // The browser takes tens of milliseconds to make the audio context and only lets a click (or a key) make one, so the first click
    // anywhere on the tab makes it: the first Play (or note preview) then only uses it instead of pausing while it is made.
    const prepareAudio = () => {
      if (!peekAudioContext()) getAudioContext();
    };
    onBeforeMount(() => {
      renderCache.live = true;
    });
    onMounted(() => {
      renderCache.live = false;
    });
    onBeforeUpdate(() => {
      renderCache = newRenderCache();
      renderCache.live = true;
    });
    // After each render: the roll's rows in view drawn (the roll made taller, a voice instrument shows fewer rows, another pattern).
    onUpdated(() => {
      renderCache.live = false;
      const scroller = [...document.querySelectorAll('.piano-roll-scroll')].find((element) => element.offsetParent);
      const pattern = scroller && rollPatternOf(scroller);
      if (pattern) updateRollWindow(pattern, scroller);
    });

    const soundEffects = () => {
      try {
        return processSoundEffectsStorageDefaults(soundEffectsStorage).soundEffects;
      } catch (e) {
        console.error('Error loading sound effects from local storage', e);
        return [];
      }
    };

    // Only sounds tagged as an instrument (see SoundFXEditor.vue's
    // isInstrument toggle) are meant to be picked as a track's
    // instrument here - a plain, untagged sound effect could still be
    // ALREADY assigned to a track from before it was untagged (see
    // trackSoundEffect, unaffected by this filter, still resolves it by id
    // regardless), but shouldn't be newly choosable from this dropdown.
    // (The AtariVox instruments, sound effects of the SpeakJet chip, are offered while the AtariVox is on: Options tab.)
    const soundEffectOptions = () => {
      const avoxOn = !!(configurationStorage.value || {}).enableAtariVox && !(configurationStorage.value || {}).pxe;
      // The AtariVox instruments that a track already uses stay in the list while the AtariVox is off (a song imported from a project that had it on): they
      // are said as silent notes, and say so, instead of leaving the track with nothing selected.
      const used = new Set();
      state.value.songs.forEach((song) => (song.patterns || []).forEach((pattern) => (pattern.tracks || []).forEach((track) => used.add(`${track.soundEffectId}`))));
      return soundEffects().filter((soundEffect) => (soundEffect.isInstrument || soundEffect.isPercussion) &&
        (avoxOn || !soundEffect.isAtariVox || used.has(`${soundEffect.id}`))).map(
          (soundEffect) => {
            // the sound of an effect is made ahead, so that the preview plays it in time
            if (soundEffect.isAtariVox) warmSpeech(avoxEffectBytes(soundEffect));
            const off = soundEffect.isAtariVox && !avoxOn ? ' (AtariVox is off)' : '';
            return {text: `${soundEffect.name || `Unnamed ${soundEffect.id}`}${off}`, value: soundEffect.id};
          });
    };

    const handleChildChange = () => {
      state.value = state.value;
    };

    // Undo/redo for the pattern editor - one stack pair per pattern id
    // (patternUndoStacks/patternRedoStacks, reactive so the toolbar buttons'
    // disabled state updates), storing plain-JSON snapshots of just the
    // fields a pattern edit can actually touch (name/tempo/useOwnTempo/
    // stepCount/loop/tracks - the same shape handleExportPattern already
    // treats as "this pattern's  content"), never its id. patternLastSnapshot
    // is a plain (non-reactive) module-level cache, not project data itself -
    // just this file's  bookkeeping for detecting "did this pattern
    // actually change since we last looked."
    const PATTERN_HISTORY_KEYS = ['name', 'tempo', 'useOwnTempo', 'stepCount', 'tracks'];
    const snapshotPattern = (pattern) => JSON.stringify(
        PATTERN_HISTORY_KEYS.reduce((acc, key) => {
          acc[key] = pattern[key]; return acc;
        }, {}));
    const patternUndoStacks = ref({});
    const patternRedoStacks = ref({});
    const patternLastSnapshot = {};

    // Seeded once, synchronously, for every pattern already on disk when this
    // component mounts - without this, a pattern's TRUE pre-edit state is
    // never captured (the reactive watcher below only ever fires AFTER a
    // mutation has already happened, by which point Vue has already applied
    // it), so the very first edit to an existing pattern would have nothing
    // to undo back to. A pattern created AFTER mount (Add/Duplicate) doesn't
    // need this same seeding - its  first watcher fire already IS its
    // true baseline, nothing existed before it to lose.
    state.value.songs.forEach((song) => song.patterns.forEach((pattern) => {
      patternLastSnapshot[pattern.id] = snapshotPattern(pattern);
    }));

    // Debounced (not one push per keystroke/drag-frame): a fast gesture like
    // dragging a note's resize handle or typing a pattern name fires this
    // watcher many times a second, and coalescing those into one undo step
    // per PAUSE in editing (not one per underlying mutation) matches how a
    // typical undo history actually reads to a user - see stopResize's
    // single "release" point for the equivalent idea applied to just resize.
    let patternHistoryDebounce = null;
    // The songs and patterns there are: a change in these (a song deleted, moved or added) is not an edit of a pattern, even when a pattern now has
    // the number another had (the cards are numbered by their place).
    const songsShape = () => state.value.songs.map((song) => `${song.id}:${song.patterns.map((pattern) => pattern.id).join(',')}`).join('|');
    let lastSongsShape = songsShape();
    watchDeep(() => state.value.songs, () => {
      clearTimeout(patternHistoryDebounce);
      patternHistoryDebounce = setTimeout(() => {
        const shape = songsShape();
        if (shape !== lastSongsShape) {
          lastSongsShape = shape;
          state.value.songs.forEach((song) => song.patterns.forEach((pattern) => {
            patternLastSnapshot[pattern.id] = snapshotPattern(pattern);
          }));
          return;
        }
        state.value.songs.forEach((song) => song.patterns.forEach((pattern) => {
          const snapshot = snapshotPattern(pattern);
          const last = patternLastSnapshot[pattern.id];
          if (last !== undefined && last !== snapshot) {
            const stack = patternUndoStacks.value[pattern.id] || [];
            noteEdit();
            patternUndoStacks.value = {...patternUndoStacks.value, [pattern.id]: newestSteps([...stack, last])};
            // A fresh edit invalidates whatever redo history existed from an
            // earlier undo - same convention as any standard undo/redo stack.
            if ((patternRedoStacks.value[pattern.id] || []).length) {
              patternRedoStacks.value = {...patternRedoStacks.value, [pattern.id]: []};
            }
          }
          patternLastSnapshot[pattern.id] = snapshot;
        }));
      }, 500);
    });

    const applyPatternSnapshot = (pattern, snapshotJson) => {
      const data = JSON.parse(snapshotJson);
      PATTERN_HISTORY_KEYS.forEach((key) => {
        pattern[key] = data[key];
      });
      // Written directly (not through the watcher above) so restoring a
      // snapshot is never itself mistaken for a new edit worth recording.
      patternLastSnapshot[pattern.id] = snapshotJson;
    };
    const canUndoPattern = (pattern) => (patternUndoStacks.value[pattern.id] || []).length > 0;
    const canRedoPattern = (pattern) => (patternRedoStacks.value[pattern.id] || []).length > 0;
    const reorderCanUndo = computed(() => canUndoReorder());
    const reorderCanRedo = computed(() => canRedoReorder());
    // The Undo and Redo of the toolbar: what was changed in the pattern being edited, or a move or a delete of a song (these need no
    // pattern, so they work with no song open).
    const canToolbarHistory = (kind) => {
      const song = activeSong();
      const pattern = song && activePattern(song);
      if (kind === 'undo') return reorderCanUndo.value || !!(pattern && canUndoPattern(pattern));
      return reorderCanRedo.value || !!(pattern && canRedoPattern(pattern));
    };
    const handleToolbarHistory = (kind) => {
      const song = activeSong();
      const pattern = song && activePattern(song);
      if (pattern) {
        (kind === 'undo' ? handleUndoPattern : handleRedoPattern)(song, pattern);
      } else if (kind === 'undo') {
        tryUndoReorder();
      } else {
        tryRedoReorder();
      }
    };

    const handleUndoPattern = (song, pattern) => {
      if (tryUndoReorder()) return;
      if (!pattern) return;
      const stack = patternUndoStacks.value[pattern.id] || [];
      if (!stack.length) return;
      const redoStack = patternRedoStacks.value[pattern.id] || [];
      patternRedoStacks.value = {...patternRedoStacks.value, [pattern.id]: newestSteps([...redoStack, snapshotPattern(pattern)])};
      patternUndoStacks.value = {...patternUndoStacks.value, [pattern.id]: stack.slice(0, -1)};
      applyPatternSnapshot(pattern, stack[stack.length - 1]);
      recalculateFitBaseWidth(song, pattern);
      handleChildChange();
      forceUpdate();
      settleEdits();
    };
    const handleRedoPattern = (song, pattern) => {
      if (tryRedoReorder()) return;
      if (!pattern) return;
      const stack = patternRedoStacks.value[pattern.id] || [];
      if (!stack.length) return;
      const undoStack = patternUndoStacks.value[pattern.id] || [];
      patternUndoStacks.value = {...patternUndoStacks.value, [pattern.id]: newestSteps([...undoStack, snapshotPattern(pattern)])};
      patternRedoStacks.value = {...patternRedoStacks.value, [pattern.id]: stack.slice(0, -1)};
      applyPatternSnapshot(pattern, stack[stack.length - 1]);
      recalculateFitBaseWidth(song, pattern);
      handleChildChange();
      forceUpdate();
    };

    // The Tempo (BPM) field's  min/max HTML attributes alone don't
    // actually stop a value typed outside that range from being applied
    // (they only affect the spin-button arrows and the input's
    // :invalid styling, not v-model) - this is what actually enforces it,
    // called from both the song- and pattern-level Tempo fields'
    // @change. Re-uses the exact same clampTempo also applied on load (see
    // processSongsStorageDefaults in blocks/music.js), so a value can't
    // reach storage out of range either way (typed directly, or loaded
    // from an older save/an imported file - see handleImportSong/
    // handleImportPattern).
    const handleTempoChange = (target) => {
      target.tempo = clampTempo(target.tempo);
      handleChildChange();
      forceUpdate();
    };

    // One shared preview-loop preference for every pattern in this song, not
    // stored per pattern - see its  migration comment in blocks/music.js
    // for why (switching which pattern is active, e.g. clicking a Sequence
    // chip, used to silently carry over whatever THAT pattern's  stored
    // loop flag happened to be). Plain assignment (not $set) is safe here -
    // processSongsStorageDefaults'  migration guarantees
    // song.patternPreviewLoop already exists as a real boolean on every song
    // by the time this can run, unlike song.loop when THAT field was new.
    const handleToggleLoopPattern = (song) => {
      song.patternPreviewLoop = !song.patternPreviewLoop;
      handleChildChange();
    };

    // The Pattern Editor section is open or closed as ONE setting for the whole
    // tab - whatever the user last chose - rather than remembered per song and
    // pattern, so every pattern (a new or duplicated one, or one picked from
    // the sequence chips) shows it the same way. useCollapsedIds keys off
    // entry.id, so this one fixed entry stands in for every pattern; the
    // song/pattern arguments below only keep the template's call sites as
    // they were. Collapsing it hides everything below the Pattern name/Length/
    // Tempo row - instruments, piano roll, zoom/playback controls, all of it.
    // The Instruments list nested inside has a separate state (below).
    const PATTERN_EDITOR_COLLAPSE_ENTRY = {id: 'pattern-editor'};
    const {isCollapsed: isPatternCollapsedRaw, toggleCollapsed: togglePatternCollapsedRaw,
      collapseAll: collapseAllPatterns} = useCollapsedIds('music-pattern', true);
    collapseAllPatterns();
    // eslint-disable-next-line no-unused-vars
    const isPatternCollapsed = (song, pattern) => isPatternCollapsedRaw(PATTERN_EDITOR_COLLAPSE_ENTRY);
    // eslint-disable-next-line no-unused-vars
    const togglePatternCollapsed = (song, pattern) => togglePatternCollapsedRaw(PATTERN_EDITOR_COLLAPSE_ENTRY);
    // Keyed by song alone (not one setting for the whole tab like the Pattern Editor above)
    // - one shared expanded/collapsed state for the whole song's Instruments
    // section, not a separate one remembered per pattern (so creating/
    // duplicating a PATTERN within an existing song never touches this at
    // all - its key, the song, hasn't changed - already exactly matching a
    // real reported requirement, "when a new pattern is created/duplicated,
    // don't change the state of the instrument section", with no extra code
    // needed for it). song.id is already globally unique (see
    // toggleSequenceCollapsed's  comment just below), so no synthetic
    // compound entry is needed here either.
    const {isCollapsed: isInstrumentsCollapsedRaw, toggleCollapsed: toggleInstrumentsCollapsedRaw,
      setCollapsed: setInstrumentsCollapsed, collapseAll: collapseAllInstruments, remapIds: remapInstrumentsCollapsedIds} =
      useCollapsedIds('music-instruments', true);
    collapseAllInstruments();
    const isInstrumentsCollapsed = (song) => isInstrumentsCollapsedRaw(song);
    const toggleInstrumentsCollapsed = (song) => toggleInstrumentsCollapsedRaw(song);

    // Same idea, one level up - the whole Sequence (play order) row (every
    // chip, plus the "Add pattern to sequence" select) collapsed away to
    // just its  label. song.id is already globally unique (unlike
    // pattern.id), so this can
    // key off the song object directly instead of needing a synthetic
    // compound entry.
    const {isCollapsed: isSequenceCollapsed, toggleCollapsed: toggleSequenceCollapsed,
      setCollapsed: setSequenceCollapsed, collapseAll: collapseAllSequences, remapIds: remapSequenceCollapsedIds} =
      useCollapsedIds('music-sequence', true);
    collapseAllSequences();

    const instance = getCurrentInstance();
    const forceUpdate = () => instance.proxy.$forceUpdate();

    // Same "growing padding + a bottom border once actually scrolled"
    // treatment as GraphicEditorToolbar.vue's .graphic-editor-toolbar/
    // isScrolled - that component finds its .editor-container ancestor
    // in an Options API mounted() hook; this is the Composition API
    // equivalent, using instance.proxy.$el (this component's root is
    // itself .editor-container's PARENT div, not that element, so this has
    // to search for it rather than just reading $el directly).
    const isMusicToolbarScrolled = ref(false);
    let musicToolbarScrollContainer = null;
    const handleMusicToolbarScroll = (event) => {
      isMusicToolbarScrolled.value = event.target.scrollTop > 0;
    };
    // The piano roll's toolbar (.piano-roll-zoom-row) is ALSO sticky (see
    // its CSS) and needs to stack directly below this one rather than
    // overlapping it - but .music-toolbar's height isn't a fixed constant:
    // it grows 4px/4px -> 10px/10px padding once actually scrolled (see
    // .music-toolbar-scrolled's comment), so a single hardcoded "top"
    // offset for the piano roll toolbar would either leave a gap or
    // overlap depending on scroll state. Measured live via ResizeObserver
    // instead (offsetHeight, not entry.contentRect, so this reads the real
    // border-box height including that padding directly, with no
    // box-sizing ambiguity) and bound to .piano-roll-zoom-row's "top"
    // through musicToolbarHeight below.
    const musicToolbarHeight = ref(0);
    let musicToolbarResizeObserver = null;

    onMounted(() => {
      musicToolbarScrollContainer = instance.proxy.$el.querySelector('.editor-container');
      if (musicToolbarScrollContainer) {
        musicToolbarScrollContainer.addEventListener('scroll', handleMusicToolbarScroll);
      }
      const musicToolbarEl = instance.proxy.$el.querySelector('.music-toolbar');
      if (musicToolbarEl && window.ResizeObserver) {
        musicToolbarResizeObserver = new ResizeObserver(() => {
          musicToolbarHeight.value = musicToolbarEl.offsetHeight;
        });
        musicToolbarResizeObserver.observe(musicToolbarEl);
      }
    });
    onBeforeUnmount(() => {
      if (musicToolbarScrollContainer) {
        musicToolbarScrollContainer.removeEventListener('scroll', handleMusicToolbarScroll);
      }
      if (musicToolbarResizeObserver) {
        musicToolbarResizeObserver.disconnect();
      }
    });

    // Plain assignment (song.loop = ...) doesn't work for a song saved
    // before this field existed - Vue 2 can't detect a brand new property
    // being added to an already-reactive object that way (see
    // processSongsStorageDefaults'  migration in blocks/music.js, which
    // is where such a song's song.loop first gets set), so the toggle
    // button's  icon/active-state bindings never re-evaluate. $set (same
    // fix DataEditor.vue's handleColumnsInput/handleColumnsChange use) plus
    // forceUpdate is what actually makes the change visible immediately -
    // confirmed directly as the cause of "can't toggle song preview
    // looping." handleToggleLoopPattern right above doesn't need this same
    // fix even though song.patternPreviewLoop is also a migrated field:
    // processSongsStorageDefaults'  migration guarantees it already
    // exists as a real boolean on every song by load time (before Vue's
    // reactivity conversion runs), unlike song.loop when THAT field was
    // first introduced.
    const handleToggleLoopSong = (song) => {
      instance.proxy.$set(song, 'loop', !song.loop);
      handleChildChange();
      forceUpdate();
    };

    // handleChildChange alone isn't reliably enough to make the piano roll's
    // slice grid lines/hover-slice math (which read state.value.subdivision
    // fresh on every render, not via a reactive computed) actually re-render
    // right away - same reasoning as every other cross-cutting mutation in
    // this file that also calls forceUpdate().
    const handleChangeSubdivision = () => {
      handleChildChange();
      forceUpdate();
    };

    // Whether the "Note duration snap" dropdown's  value is actually
    // applied right now - a page-local UI preference (not project data,
    // same as autoFollowPlayback), separate from state.subdivision itself
    // so toggling this off and back on always restores exactly whatever
    // slice count was last selected, rather than the dropdown's  value
    // having to change (e.g. to 1) to temporarily get unsnapped placement.
    const snapEnabled = ref(true);
    const handleToggleSnap = () => {
      snapEnabled.value = !snapEnabled.value;
      forceUpdate();
    };

    // Which gesture a click/drag on the piano roll grid performs right now -
    // a page-local UI preference (not project data), shared across every
    // song/pattern the same way snapEnabled/pianoRollZoom already are, not
    // one per pattern. 'draw' is the default, matching this grid's
    // historical plain-click-to-place behavior before these tools existed.
    const pianoRollTool = ref('draw');
    const setPianoRollTool = (tool) => {
      // Switching away from Select (to Draw/Erase, or back to Select on a
      // DIFFERENT track - see setActiveTrack) drops whatever was selected -
      // a stale selection from a tool/track switch away and back would
      // otherwise silently still be there for the NEXT Move drag to grab,
      // with no visual trace of it left on screen to explain why several
      // notes suddenly moved together.
      if (tool !== 'move') pianoRollSelection.value = new Set();
      pianoRollTool.value = tool;
    };
    // The active track's notes currently marquee-selected (Select
    // tool - see handleSelectMouseDown/stopMarqueeSelect below), as a Set of
    // direct note-object references (stable for a note's lifetime - a
    // note is never replaced in place, only pushed/spliced - so reference
    // equality is all this needs, no separate id scheme). Checked by the
    // Move tool (handleCellMouseDown) to move every selected note together
    // instead of just whichever one was actually clicked.
    const pianoRollSelection = ref(new Set());
    const isNoteSelected = (note) => pianoRollSelection.value.has(note);
    // The slice count actually in effect for note placement/resizing and
    // the grid lines that reflect it - the dropdown's  value when snap
    // is on, or 1 (the whole step, i.e. no sub-step snapping at all) when
    // it's off. Every place that used to read state.value.subdivision
    // directly reads this instead, so flipping the toggle takes effect
    // everywhere at once without touching the stored dropdown value.
    // (A computed: every cell of the piano roll asks for it while drawing, thousands of times when the tab opens.)
    const effectiveSubdivisionValue = computed(() => (snapEnabled.value ? Math.max(1, Math.round(state.value.subdivision || 1)) : 1));
    const effectiveSubdivision = () => effectiveSubdivisionValue.value;
    // The piano roll (thousands of cells) is drawn a moment after the rest of the tab, so the tab shows at once.
    const pianoRollReady = ref(false);
    onMounted(() => window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
      pianoRollReady.value = true;
    })));

    // Which pattern is shown in each song's single pattern editor - a view
    // preference, not project data, so it isn't stored alongside the song
    // itself (same reasoning as hooks/collapse.js's collapsed-card state).
    // Backed by useMusicEditorActiveState's  module-level ref (persisted
    // to localStorage) rather than a plain local ref, so it survives Vue
    // Router destroying and recreating this component when the user leaves
    // and returns to the Music tab.
    const {activePatternIdsRef, activeTrackIdsRef, activeSongIdRef, setActivePatternId, setActiveTrackId,
      setActiveSongId, remapSongIds} = useMusicEditorActiveState();
    const activePatternId = (song) =>
      activePatternIdsRef.value[song.id] || (song.patterns[0] && song.patterns[0].id);
    const setActivePattern = (song, patternId) => {
      // Captured before switching: the instrument (soundEffectId) the
      // OUTGOING pattern currently has active. Track ids are only unique
      // WITHIN a pattern (see hiddenTrackKey's  comment), so the
      // per-pattern activeTrackIdsRef entry below can't carry "the same
      // instrument" across patterns by itself - matching by soundEffectId
      // instead keeps whichever instrument the user was just looking at
      // selected on the new pattern too, whenever that same instrument is
      // also used there, rather than falling back to track 1 every time.
      const previousPattern = activePattern(song);
      const previousTrack = previousPattern && activeTrackFor(previousPattern);
      const previousSoundEffectId = previousTrack && previousTrack.soundEffectId;

      // Whether pattern PLAYBACK (as opposed to just which pattern is being
      // viewed/edited) should follow this switch too - only when the
      // pattern currently sounding is the one being switched AWAY from
      // (the only way pattern playback ever starts is the "Play this
      // pattern" button, which always acts on whichever pattern is active
      // at the moment it's clicked - see handlePlayPattern - so this is the
      // one case where "switch selection" and "switch what's playing"
      // should track each other). Confirmed directly as a real bug
      // otherwise: switching to a different pattern while one loops left
      // the OLD pattern quietly looping in the background - Loop/Stop
      // buttons, now bound to the newly active pattern, stopped doing
      // anything audible, since they were reading/writing a pattern that
      // wasn't the one actually playing.
      const shouldFollowPlayback = previousPattern && playingPatternId.value === previousPattern.id &&
        patternId !== previousPattern.id;

      setActivePatternId(song.id, patternId);
      const pattern = song.patterns.find(({id}) => id === patternId);
      // Full handleFitZoom (recalculate AND reset zoom to 1), not just
      // recalculateFitBaseWidth alone - pianoRollZoom is a single value
      // shared across every song/pattern (see its comment), so without
      // this, switching to a pattern of a different length than whatever
      // was last viewed showed it at that stale zoom percentage instead of
      // fit to ITS length - confirmed as a real reported bug ("isn't
      // auto-resizing the zoom to the pattern length by default").
      if (pattern) handleFitZoom(song, pattern);
      if (pattern && previousSoundEffectId != null) {
        const matchingTrack = pattern.tracks
            .find((track) => track.soundEffectId === previousSoundEffectId);
        if (matchingTrack) setActiveTrack(pattern, matchingTrack);
      }
      if (pattern && shouldFollowPlayback) handlePlayPattern(song, pattern);
      // Switching patterns can swap in a whole new set of tracks whose
      // v-selects (Channel, Instrument) Vue's  v-for keying (by
      // track.id) may reuse the SAME DOM node for, if the new pattern
      // happens to have a track sharing that id with the old one's (e.g.
      // both patterns' first track is id 1) - a plain reactive update
      // alone left a reused select showing the PREVIOUS pattern's
      // value rather than the new track's, same class of stale-Vuetify-
      // select bug as the Sound tab's  Frequency field and this same
      // Channel field's  default-value display, both already fixed the
      // same way. Bare forceUpdate() (not handleChildChange - no project
      // data actually changed here, just which pattern is being viewed).
      forceUpdate();
    };
    const activePattern = (song) => renderMemo(renderCache.activePattern, song.id, () =>
      song.patterns.find(({id}) => id === activePatternId(song)) || song.patterns[0]);

    // Which song the single editor below is showing - a view preference,
    // not project data (same reasoning as activePatternId above), persisted
    // so it survives leaving and returning to this tab. Unlike
    // activePatternId (keyed per-song, since every song has its
    // separately-remembered active pattern), there's only ever one song
    // being edited at a time, so this is a single scalar id, not a map.
    const activeSongId = () =>
      activeSongIdRef.value != null && state.value.songs.some(({id}) => id === activeSongIdRef.value) ?
        activeSongIdRef.value : (state.value.songs[0] && state.value.songs[0].id);
    const activeSong = () => state.value.songs.find(({id}) => id === activeSongId()) || state.value.songs[0];
    // A one-item-or-empty array wrapper around activeSong() purely so the
    // template can get a "song" binding for the single active song via a
    // plain v-for (Vue 2 templates have no other way to introduce a local
    // variable) - the editor below it is otherwise unchanged from when it
    // was one card among many in a v-for over every song.
    const activeSongArray = computed(() => {
      const song = activeSong();
      return song ? [song] : [];
    });
    const setActiveSong = (songId) => {
      setActiveSongId(songId);
      // Same free fit-to-length as setActivePattern gives a pattern switch -
      // switching songs also swaps in a whole different piano roll (this
      // song's active pattern), which needs fitting to ITS length too,
      // not whatever zoom was last left over from the previous song.
      const song = state.value.songs.find(({id}) => id === songId);
      const pattern = song && activePattern(song);
      if (pattern) handleFitZoom(song, pattern);
      // (The new song's piano roll is not in the page yet, so it is fitted again once it is.)
      if (song) fitZoomWhenShown(song.id);
      forceUpdate();
    };

    const songName = (songId) => {
      const song = state.value.songs.find(({id}) => id == songId);
      return song ? (song.name || `Song ${songId}`) : `Song ${songId}`;
    };
    const songOptions = () => state.value.songs.map(
        (song) => ({text: song.name || `Song ${song.id}`, value: song.id}))
        .sort((a, b) => a.text.localeCompare(b.text, undefined, {sensitivity: 'base'}));

    // Combined "Editing song"/"Song name" field (see the template's
    // v-combobox) - same exact behavior as handlePatternFieldChange below,
    // just for the song picker instead of the pattern one: picking an
    // EXISTING song switches which one is active, typing a name that
    // doesn't match any OTHER song renames whichever song is CURRENTLY
    // active.
    const handleSongFieldChange = (text) => {
      const value = text && typeof text === 'object' ? text.text : text;
      if (typeof value !== 'string') return;
      const trimmed = value.trim();
      if (!trimmed) return;
      const current = activeSong();
      if (trimmed === songName(current.id)) return;
      const matched = state.value.songs.find((s) => s.id !== current.id && songName(s.id) === trimmed);
      if (matched) {
        setActiveSong(matched.id);
        return;
      }
      current.name = trimmed;
      handleChildChange();
      forceUpdate();
    };

    // Combined "Editing pattern"/"Pattern name" field (see the template's
    // v-combobox) - picking an EXISTING pattern from its dropdown
    // switches which one is active, exactly like the old separate
    // "Editing pattern" select did; typing something that doesn't match
    // any OTHER existing pattern's  name instead renames whichever
    // pattern is CURRENTLY active, exactly like the old separate
    // "Pattern name" field did. Both cases arrive here as a plain string
    // (v-combobox's  model is the display text itself, not a
    // patternId - unlike v-select, it doesn't do an item-value lookup for
    // an externally-set :value, so binding this to an id the way the old
    // "Editing pattern" select could just showed the raw id number
    // instead of the pattern's  name - confirmed directly), so which
    // case this is has to be told apart by matching that text against
    // every OTHER pattern's  name instead.
    const handlePatternFieldChange = (song, text) => {
      // v-combobox's @change can hand back the raw {text, value} ITEM
      // object instead of a plain string - happens whenever the typed text
      // lands on an existing option (item-text is set here, but no
      // item-value, so nothing tells it to collapse a selected item down to
      // a primitive) - confirmed directly as a real bug: renaming silently
      // did nothing (the typeof guard below bounced the object straight
      // back out) while the input's  leftover typed text stayed
      // visible until the next re-render quietly reverted it, LOOKING like
      // the rename either failed or hit the wrong pattern.
      const value = text && typeof text === 'object' ? text.text : text;
      if (typeof value !== 'string') return;
      const trimmed = value.trim();
      if (!trimmed) return;
      const current = activePattern(song);
      if (trimmed === patternName(song, current.id)) return;
      const matched = song.patterns.find((p) => p.id !== current.id && patternName(song, p.id) === trimmed);
      if (matched) {
        setActivePattern(song, matched.id);
        return;
      }
      current.name = trimmed;
      handleChildChange();
      forceUpdate();
    };

    const handleAddSong = () => {
      const songs = state.value.songs;
      const maxId = max(songs.map((o) => o.id)) || 0;
      const firstSoundEffectId = soundEffects().length ? soundEffects()[0].id : 1;
      // Captured BEFORE pushing the new song - the song the user is
      // actually looking at right now, whose sequence/instruments/pattern
      // section states the new song's brand new (otherwise-defaulted-
      // collapsed) sections should match. A real reported refinement over
      // an earlier version of this fix, which force-expanded all three
      // instead: "the sequencer section shouldn't open, just leave
      // sequencer and pattern editor in whatever their current state is" -
      // copying whatever's already showing, not assuming "expanded" is
      // always wanted.
      const previousSong = activeSong();
      const newSong = {
        id: maxId + 1,
        name: `Song ${maxId + 1}`,
        patterns: [{
          id: 1,
          name: 'Pattern 1',
          tempo: DEFAULT_TEMPO,
          useOwnTempo: false,
          stepCount: DEFAULT_PATTERN_STEPS,
          tracks: [emptyTrack(1, firstSoundEffectId)],
        }],
        sequence: [{id: 1, patternId: 1, count: 1}],
      };
      songs.push(newSong);
      if (previousSong) {
        setSequenceCollapsed(newSong, isSequenceCollapsed(previousSong));
        setInstrumentsCollapsed(newSong, isInstrumentsCollapsed(previousSong));
      }
      setActiveSong(newSong.id);
      handleChildChange();
      forceUpdate();
      // pianoRollBaseWidth/pianoRollZoom are shared across every song (not
      // per-song state), so a freshly added song otherwise just inherits
      // whatever was left over from the last song/pattern edited, rather
      // than a real 100% fit to its piano-roll-scroll width - the same
      // gap handleFitZoom's  button fixes for an EXISTING pattern.
      // setActiveSong above already calls handleFitZoom, but this new
      // song's .piano-roll-scroll element doesn't exist in the DOM yet at
      // that point - recalculateFitBaseWidth's querySelector would find
      // nothing and silently fall back to the unmeasured default width, so
      // this nextTick fixup re-measures once it actually exists.
      nextTick(() => handleFitZoom(newSong, newSong.patterns[0]));
    };

    const handleDuplicateSong = (song) => {
      if (!song) return;
      const songs = state.value.songs;
      const maxId = max(songs.map((o) => o.id)) || 0;
      const newSong = {
        ...structuredClone(song),
        id: maxId + 1,
        name: `${song.name || 'Song'} copy`,
      };
      songs.push(newSong);
      // Same reasoning as handleAddSong's setCollapsed calls - copies
      // the state from the song actually being duplicated (not some other
      // active song), since that's the state the user would reasonably
      // expect its copy to start in. Reads from/writes to patterns[0]
      // specifically on both sides (not activePattern(song), which could be
      // a different pattern than patterns[0] if the user had navigated
      // elsewhere first) - activePattern(newSong) just below falls back to
      // newSong.patterns[0] regardless, since a brand new song.id has no
      // remembered "active pattern" yet, so patterns[0] is the one
      // actually shown either way.
      setSequenceCollapsed(newSong, isSequenceCollapsed(song));
      setInstrumentsCollapsed(newSong, isInstrumentsCollapsed(song));
      setActiveSong(newSong.id);
      handleChildChange();
      // Same DOM-not-ready-yet reasoning as handleAddSong's nextTick.
      nextTick(() => handleFitZoom(newSong, activePattern(newSong)));
    };

    const handleDeleteSong = (song) => {
      const wasActive = activeSongId() === song.id;
      // The songs after it are numbered again, and what names a song (blocks, data table cells) follows.
      const {remaining, idMap} = removeCards('music', state.value.songs, [song.id]);
      state.value.songs = remaining;
      if (idMap) {
        remapInstrumentsCollapsedIds(idMap);
        remapSequenceCollapsedIds(idMap);
        remapSongIds(idMap);
      }
      if (wasActive) {
        setActiveSong(state.value.songs[0] && state.value.songs[0].id);
      }
      handleChildChange();
      forceUpdate();
    };

    // Song data (name/tempo/loop/patterns/sequence) as a standalone .vcsmus
    // file, for sharing a song between projects or keeping an external
    // backup - the song's  id isn't included (see handleImportSong,
    // which keeps the IMPORTING song's id rather than the file's), since
    // ids are only meaningful within a single project's  storage. Also
    // bundles every Sound tab instrument any of this song's tracks
    // actually points at (see soundEffectIdsUsedBySong/handleImportSong's
    // importSoundEffects) - without this, a song exported and opened
    // in a different project would still LOOK complete (every note has a
    // soundEffectId), but every one of those ids would be pointing at
    // either nothing or, worse, some unrelated instrument that just
    // happens to already occupy that id in the target project.
    const soundEffectIdsUsedBySong = (song) => {
      const ids = new Set();
      (song.patterns || []).forEach((pattern) => {
        (pattern.tracks || []).forEach((track) => {
          if (track.soundEffectId != null) ids.add(String(track.soundEffectId));
        });
      });
      return ids;
    };
    // The song as a standard MIDI file (see utils/midi-file.js).
    const handleExportSongMidi = (song) => {
      if (!song) return;
      const blob = new Blob([songToMidi(song, soundEffects())], {type: 'audio/midi'});
      const filename = (song.name || `song-${song.id}`).replace(/[^A-Za-z0-9]+/g, '_');
      saveAs(blob, `Song_${filename}-${getDateInfix()}.mid`);
    };

    // A standard MIDI file read into a song (see parseMidi and midiSongParts in utils/midi-file.js): after the file is picked, a dialog sets whether
    // it is a new song or takes the place of the song shown, and for each of its tracks (each MIDI channel of a track) the channel and instrument
    // that play it (None: left out). The song takes the file's tempo; the notes are put on the snap's grid.
    const midiImport = ref(null);
    const midiImportChannelItems = () => [{text: 'None', value: null}, ...channelOptions().map(([text, value]) => ({text, value: Number(value)}))];
    const midiImportInstrumentItems = () => {
      const voices = new Set(soundEffects().filter((soundEffect) => soundEffect.isAtariVox).map(({id}) => `${id}`));
      return soundEffectOptions().filter(({value}) => !voices.has(`${value}`));
    };
    const handleImportSongMidi = () => {
      openFileDialog('.mid,.midi')
          .then((file) => file.arrayBuffer().then((buffer) => ({file, parsed: parseMidi(buffer)})))
          .then(({file, parsed}) => {
            const sources = parsed.sources.filter((source) => source.notes.length);
            const instruments = soundEffects().filter((soundEffect) => !soundEffect.isAtariVox);
            const pitched = instruments.find((soundEffect) => soundEffect.isInstrument && !soundEffect.isPercussion) || instruments[0];
            const drum = instruments.find((soundEffect) => soundEffect.isPercussion) || pitched;
            // (The tracks with the most notes are given the channels, one each.)
            const channels = channelOptions().map(([, value]) => Number(value));
            const busiest = sources.slice().sort((a, b) => b.notes.length - a.notes.length).slice(0, channels.length);
            const choices = {};
            sources.forEach((source) => {
              const index = busiest.indexOf(source);
              const sound = source.channel === 9 ? drum : pitched;
              choices[source.key] = {channel: index >= 0 ? channels[index] : null, soundEffectId: sound ? sound.id : null};
            });
            midiImport.value = {name: file.name.replace(/\.midi?$/i, ''), tempo: parsed.tempo, sources, choices, mode: 'new',
              error: sources.length ? '' : 'This MIDI file has no notes.'};
          })
          .catch((e) => {
            console.error('Failed to read MIDI file', e);
            midiImport.value = {name: '', tempo: DEFAULT_TEMPO, sources: [], choices: {}, mode: 'new', error: `This file could not be read as a MIDI file (${e.message}).`};
          });
    };
    // The note an instrument plays on a channel for a MIDI key: its Hit for an instrument with no notes, else the key, an octave up or down (the
    // nearest) when it cannot play it, else the nearest note it can play.
    const midiImportNote = (channel, soundEffectId, key) => {
      const track = {soundEffectId, channel};
      const rows = currentSharedNoteRows();
      const hit = rows.find((row) => row.midi === 'hit');
      if (hit && rowIsAvailable(track, hit)) return {midi: 'hit', audf: null};
      const playable = rows.filter((row) => typeof row.midi === 'number' && rowIsAvailable(track, row));
      if (!playable.length) return null;
      const distance = (row) => Math.abs(row.midi - key);
      const octave = playable.filter((row) => (row.midi - key) % 12 === 0).sort((a, b) => distance(a) - distance(b))[0];
      const row = octave || playable.slice().sort((a, b) => distance(a) - distance(b))[0];
      return {midi: row.midi, audf: rowAudf(track, row)};
    };
    const handleApplyMidiImport = () => {
      const plan = midiImport.value;
      if (!plan || !plan.sources.length) return;
      const tempo = clampTempo(plan.tempo);
      // (The notes' times were taken at the file's tempo: at a tempo kept in range they are moved to keep their times.)
      const scale = tempo / (plan.tempo || tempo);
      const sources = plan.sources.map((source) => ({...source, notes: source.notes.map((note) => ({...note, start: note.start * scale, end: note.end * scale}))}));
      const {patterns, clips} = midiSongParts(sources, plan.choices, subdivisionUnitLength(), midiImportNote);
      if (!patterns.length) {
        midiImport.value = {...plan, error: 'No notes to import: give a track a channel and an instrument that can play its notes.'};
        return;
      }
      const songs = state.value.songs;
      const contents = {tempo, patterns, clips, sequence: clips.map(({id, patternId, count}) => ({id, patternId, count}))};
      let song = plan.mode === 'replace' ? activeSong() : null;
      if (song) {
        Object.assign(song, contents);
        Vue.set(song, 'clips', clips);
        setActivePattern(song, patterns[0].id);
      } else {
        const previousSong = activeSong();
        const id = (max(songs.map((o) => o.id)) || 0) + 1;
        song = {id, name: plan.name || `Song ${id}`, loop: false, ...contents};
        songs.push(song);
        if (previousSong) {
          setSequenceCollapsed(song, isSequenceCollapsed(previousSong));
          setInstrumentsCollapsed(song, isInstrumentsCollapsed(previousSong));
        }
      }
      midiImport.value = null;
      setActiveSong(song.id);
      handleChildChange();
      forceUpdate();
      nextTick(() => handleFitZoom(song, song.patterns[0]));
    };
    const handleExportSong = (song) => {
      const usedIds = soundEffectIdsUsedBySong(song);
      const usedSoundEffects = soundEffects().filter(({id}) => usedIds.has(String(id)));
      // eslint-disable-next-line no-unused-vars
      const {id, ...songData} = song;
      const exportData = {...appVersionField(), ...songData, soundEffects: usedSoundEffects};
      const blob = new Blob([JSON.stringify(exportData, null, 2)], {type: 'application/json'});
      const filename = (song.name || `song-${song.id}`).replace(/[^A-Za-z0-9]+/g, '_');
      saveAs(blob, `Song_${filename}-${getDateInfix()}.vcsmus`);
    };

    // Adds whichever of an imported song's  bundled instruments (see
    // handleExportSong above) aren't already covered by an EXISTING Sound
    // tab card of the same name - matched by name rather than by the
    // file's  id, since that id only ever meant something in the
    // project the song was originally exported from, and could collide
    // with an unrelated instrument already sitting at that same id here.
    // A name match instead means re-importing a song into the SAME
    // project (or one that already has that instrument, e.g. from a
    // previous import) reuses the existing card instead of piling up
    // duplicates. Returns oldId -> newId (or reused existing id), for
    // handleImportSong to rewrite the incoming patterns'  track.
    // soundEffectId references with.
    const importSoundEffects = (importedSoundEffects) => {
      const idMap = {};
      if (!Array.isArray(importedSoundEffects) || !importedSoundEffects.length) return idMap;
      const current = processSoundEffectsStorageDefaults(soundEffectsStorage);
      let maxId = max(current.soundEffects.map((o) => o.id)) || 0;
      importedSoundEffects.forEach((effect) => {
        if (!effect || typeof effect !== 'object') return;
        const oldId = effect.id;
        const existing = effect.name && current.soundEffects.find((o) => o.name === effect.name);
        if (existing) {
          if (oldId != null) idMap[oldId] = existing.id;
          return;
        }
        maxId += 1;
        current.soundEffects.push({...effect, id: maxId, name: effect.name || `Sound effect ${maxId}`});
        if (oldId != null) idMap[oldId] = maxId;
      });
      soundEffectsStorage.value = current;
      // (A song with an AtariVox instrument is silent for it without the AtariVox.)
      if (importedSoundEffects.some((effect) => effect && effect.isAtariVox)) ensureAtariVoxOn('the instruments of the imported song');
      return idMap;
    };

    // Overwrites this song card's  data with a previously exported .vcsmus
    // file's contents - keeps this song's  id (see handleExportSong)
    // untouched so every music_play_song/music_song_stopped block already
    // pointing at this card keeps working, exactly like handleImportCsv in
    // DataEditor.vue keeps a data table's  id on import.
    const handleImportSong = (song) => {
      openFileDialog('.vcsmus,.json')
          .then((file) => file.text())
          .then((text) => {
            const parsed = JSON.parse(text);
            if (!parsed || !Array.isArray(parsed.patterns)) {
              throw new Error('File does not contain valid song data');
            }
            // eslint-disable-next-line no-unused-vars
            const {'app-version': appVersion, soundEffects: importedSoundEffects, ...songData} = parsed;
            const idMap = importSoundEffects(importedSoundEffects);
            // Always resolved through idMap, never left as the raw imported
            // id - a track whose id has no idMap entry (the bundle didn't
            // include it) would otherwise keep pointing at whatever
            // UNRELATED instrument already happens to occupy that same
            // numeric id in this project from before the import, silently
            // showing the wrong (stale, pre-import) instrument rather than
            // the one this track actually meant. Cleared to null instead -
            // the Instrument select below has no "unset" option; null just
            // reads as no selection made, which is honest about what's
            // actually known here, rather than a guess that looks correct.
            songData.patterns.forEach((pattern) => {
              (pattern.tracks || []).forEach((track) => {
                if (track.soundEffectId != null) {
                  track.soundEffectId = idMap[track.soundEffectId] != null ? idMap[track.soundEffectId] : null;
                }
              });
            });
            // Normalized the same way a stored project's  sequence is
            // (see processSongsStorageDefaults in blocks/music.js) - an
            // OLDER exported song file (from before repeat groups
            // existed) would otherwise still have its  sequence as a
            // flat array of raw patternIds, bypassing that normalization
            // entirely, since import overwrites this song's fields
            // directly rather than going through the storage-load path.
            songData.sequence = normalizeSequenceGroups(songData.sequence);
            Object.assign(song, songData, {id: song.id});
            if (activePatternId(song) && !song.patterns.some(({id: pid}) => pid === activePatternId(song))) {
              setActivePattern(song, song.patterns[0] && song.patterns[0].id);
            }
            handleChildChange();
            forceUpdate();
          })
          .catch((e) => console.error('Failed to import song', e));
    };

    // Every song in the project as one .vcsmus "song bank" file (the toolbar's
    // database-export button): each song as handleExportSong writes it, minus
    // its id, plus every Sound tab instrument any of them uses.
    const handleExportSongBank = () => {
      const usedIds = new Set();
      state.value.songs.forEach((song) => soundEffectIdsUsedBySong(song).forEach((id) => usedIds.add(id)));
      const usedSoundEffects = soundEffects().filter(({id}) => usedIds.has(String(id)));
      const exportData = {
        ...appVersionField(),
        // eslint-disable-next-line no-unused-vars
        songs: state.value.songs.map(({id, ...songData}) => songData),
        soundEffects: usedSoundEffects,
      };
      const blob = new Blob([JSON.stringify(exportData, null, 2)], {type: 'application/json'});
      saveAs(blob, `Songs-${getDateInfix()}.vcsmus`);
    };

    // Loads a song bank file (see handleExportSongBank). Like the Sound tab's
    // sound bank: a song whose name matches one already in the project has
    // its contents replaced (keeping that song's id, so every block pointing
    // at it still works), and every other song in the file is added as a new
    // one. Instruments are matched by name through importSoundEffects, the
    // same as importing one song.
    const handleImportSongBank = () => {
      openFileDialog('.vcsmus,.json')
          .then((file) => file.text())
          .then((text) => {
            const parsed = JSON.parse(text);
            if (!parsed || !Array.isArray(parsed.songs)) {
              throw new Error('File does not contain a song bank');
            }
            const idMap = importSoundEffects(parsed.soundEffects);
            const songs = state.value.songs;
            let maxId = max(songs.map((o) => o.id)) || 0;
            parsed.songs.forEach((imported) => {
              if (!imported || !Array.isArray(imported.patterns)) return;
              // eslint-disable-next-line no-unused-vars
              const {id: importedId, soundEffects: bundled, ...songData} = imported;
              songData.patterns.forEach((pattern) => {
                (pattern.tracks || []).forEach((track) => {
                  if (track.soundEffectId != null) {
                    track.soundEffectId = idMap[track.soundEffectId] != null ? idMap[track.soundEffectId] : null;
                  }
                });
              });
              songData.sequence = normalizeSequenceGroups(songData.sequence);
              const existing = songData.name && songs.find((o) => o.name === songData.name);
              if (existing) {
                Object.assign(existing, songData, {id: existing.id});
                if (activePatternId(existing) && !existing.patterns.some(({id: pid}) => pid === activePatternId(existing))) {
                  setActivePattern(existing, existing.patterns[0] && existing.patterns[0].id);
                }
              } else {
                maxId += 1;
                songs.push({
                  loop: false, patternPreviewLoop: false, ...songData, id: maxId, name: songData.name || `Song ${maxId}`,
                });
              }
            });
            handleChildChange();
            forceUpdate();
          })
          .catch((e) => console.error('Failed to import song bank', e));
    };

    // Same bundled-instruments reasoning as soundEffectIdsUsedBySong above,
    // just scoped to one pattern's  tracks instead of every pattern in
    // a whole song.
    const soundEffectIdsUsedByPattern = (pattern) => {
      const ids = new Set();
      (pattern.tracks || []).forEach((track) => {
        if (track.soundEffectId != null) ids.add(String(track.soundEffectId));
      });
      return ids;
    };

    // Same shape/reasoning as handleExportSong above, one level down - a
    // single pattern (with its  bundled instruments) as a standalone
    // .vcsmus file, for reusing one pattern across songs/projects without
    // dragging the whole song along with it.
    const handleExportPattern = (pattern) => {
      const usedIds = soundEffectIdsUsedByPattern(pattern);
      const usedSoundEffects = soundEffects().filter(({id}) => usedIds.has(String(id)));
      // eslint-disable-next-line no-unused-vars
      const {id, ...patternData} = pattern;
      const exportData = {...appVersionField(), ...patternData, soundEffects: usedSoundEffects};
      const blob = new Blob([JSON.stringify(exportData, null, 2)], {type: 'application/json'});
      const filename = (pattern.name || `pattern-${pattern.id}`).replace(/[^A-Za-z0-9]+/g, '_');
      saveAs(blob, `${filename}-${getDateInfix()}.vcsmus`);
    };

    // Overwrites this pattern's  data with a previously exported .vcsmus
    // file's contents - keeps this pattern's  id (see
    // handleExportPattern) untouched so the song's  Sequence list
    // (which references patterns by id, not position - see
    // handleAddSequenceStep) keeps pointing at the same slot. Reuses
    // importSoundEffects (see handleImportSong above) for the same
    // name-matched instrument reuse/creation.
    const handleImportPattern = (song, pattern) => {
      openFileDialog('.vcsmus,.json')
          .then((file) => file.text())
          .then((text) => {
            const parsed = JSON.parse(text);
            if (!parsed || !Array.isArray(parsed.tracks)) {
              throw new Error('File does not contain valid pattern data');
            }
            // eslint-disable-next-line no-unused-vars
            const {'app-version': appVersion, soundEffects: importedSoundEffects, ...patternData} = parsed;
            const idMap = importSoundEffects(importedSoundEffects);
            // Same reasoning as handleImportSong above: always resolved
            // through idMap, cleared to null rather than left pointing at
            // an unrelated pre-existing instrument that happens to share
            // the raw imported id.
            (patternData.tracks || []).forEach((track) => {
              if (track.soundEffectId != null) {
                track.soundEffectId = idMap[track.soundEffectId] != null ? idMap[track.soundEffectId] : null;
              }
            });
            Object.assign(pattern, patternData, {id: pattern.id});
            recalculateFitBaseWidth(song, pattern);
            handleChildChange();
            forceUpdate();
          })
          .catch((e) => console.error('Failed to import pattern', e));
    };

    const handleAddPattern = (song) => {
      const maxId = max(song.patterns.map((o) => o.id)) || 0;
      const firstSoundEffectId = soundEffects().length ? soundEffects()[0].id : 1;
      const newPattern = {
        id: maxId + 1,
        name: `Pattern ${maxId + 1}`,
        tempo: DEFAULT_TEMPO,
        useOwnTempo: false,
        stepCount: DEFAULT_PATTERN_STEPS,
        loop: false,
        tracks: [emptyTrack(1, firstSoundEffectId)],
      };
      song.patterns.push(newPattern);
      // setActivePattern itself now already fits the zoom to whichever
      // pattern becomes active (see its comment), so a brand new
      // pattern gets that for free here - no separate handleFitZoom call
      // needed.
      setActivePattern(song, newPattern.id);
      handleChildChange();
      forceUpdate();
    };

    const handleDuplicatePattern = (song, pattern) => {
      if (!pattern) return;
      const maxId = max(song.patterns.map((o) => o.id)) || 0;
      const newPattern = {
        ...structuredClone(pattern),
        id: maxId + 1,
        name: `${pattern.name || 'Pattern'} copy`,
      };
      song.patterns.push(newPattern);
      // Same free fit-to-length as handleAddPattern above, via
      // setActivePattern.
      setActivePattern(song, newPattern.id);
      handleChildChange();
      forceUpdate();
    };

    const handleDeletePattern = (song, pattern) => {
      song.patterns = song.patterns.filter(({id}) => id != pattern.id);
      // (The sequence's groups and the playlist's clips that play the pattern go with it.)
      song.sequence = song.sequence.filter((group) => group.patternId != pattern.id);
      if (Array.isArray(song.clips) && song.clips.length) {
        song.clips = song.clips.filter((clip) => clip.patternId != pattern.id).map((clip, i) => ({...clip, id: i + 1}));
      }
      if (activePatternId(song) === pattern.id) {
        setActivePattern(song, song.patterns[0] && song.patterns[0].id);
      }
      handleChildChange();
      forceUpdate();
    };

    // While the length is being typed or stepped, the roll follows it (a number in range is fitted to at once). The notes past the end are only
    // cut, and the number kept in range, when the change is done (handleStepCountChange).
    const handleStepCountTyping = (song, pattern) => {
      const steps = Number(pattern.stepCount);
      if (!Number.isFinite(steps) || steps < MIN_PATTERN_STEPS || steps > MAX_PATTERN_STEPS) return;
      handleFitZoom(song, pattern);
      forceUpdate();
    };
    const handleStepCountChange = (song, pattern) => {
      pattern.stepCount = clampPatternSteps(pattern.stepCount);
      const maxUnits = pattern.stepCount * LENGTH_UNITS_PER_STEP;
      pattern.tracks.forEach((track) => {
        track.notes = track.notes
            .filter((note) => note.step < maxUnits)
            .map((note) => ({...note, length: Math.min(note.length, maxUnits - note.step)}));
      });
      // Full handleFitZoom (recalculate AND reset zoom to 1), not just
      // recalculateFitBaseWidth alone - a Length edit should always
      // re-fit the view to the new step count, not just recalibrate what
      // "100%" means while leaving whatever zoom level was already set
      // (which would read as "100%" but not actually look like a fit).
      handleFitZoom(song, pattern);
      handleChildChange();
      forceUpdate();
    };

    // Which instrument row a pattern's shared piano roll is currently
    // editing - a view preference, not project data (same reasoning and
    // same persisted-ref backing as activePatternIds above).
    const activeTrackFor = (pattern) => renderMemo(renderCache.activeTrack, pattern, () => {
      const id = activeTrackIdsRef.value[pattern.id];
      return pattern.tracks.find((track) => track.id === id) || pattern.tracks[0];
    });
    const isActiveTrack = (pattern, track) => activeTrackFor(pattern) === track;
    const setActiveTrack = (pattern, track) => {
      setActiveTrackId(pattern.id, track.id);
      // The marquee selection (see pianoRollSelection) only ever holds the
      // PREVIOUSLY active track's notes - switching tracks would
      // otherwise leave a Move drag grabbing a different track's notes than
      // whichever one the user can currently see/intend to edit.
      pianoRollSelection.value = new Set();
    };

    // Which instrument rows' notes are hidden from the shared piano roll - a
    // view preference (not project data), purely visual: hiding a track
    // doesn't change monophonic/channel blocking or anything else about it,
    // just whether its  note bars are drawn. Keyed by pattern id (not
    // just track id) since track ids are only unique WITHIN a pattern, not
    // globally - two different patterns can each have their "track 1".
    const hiddenTrackIds = ref({});
    const hiddenTrackKey = (pattern, track) => `${pattern.id}:${track.id}`;
    const isTrackHidden = (pattern, track) => !!hiddenTrackIds.value[hiddenTrackKey(pattern, track)];
    const handleToggleTrackVisibility = (pattern, track) => {
      const key = hiddenTrackKey(pattern, track);
      hiddenTrackIds.value = {...hiddenTrackIds.value, [key]: !hiddenTrackIds.value[key]};
    };

    // Which instrument rows are explicitly silenced during pattern/song
    // preview playback - same "view preference, not project data" shape as
    // hiddenTrackIds above, just for audio instead of the piano roll's
    // display (doesn't touch the compiled ROM at all - that has no concept
    // of muting, only the Music tab's  browser preview does). This is
    // only HALF of a track's  effective muted state now - see
    // isTrackMuted below, which also factors in soloedTrackIds.
    //
    // Keyed by SONG id + track id (not pattern id like hiddenTrackIds
    // above) - a single mute/solo toggle is meant to apply across every
    // pattern in the song at once (e.g. muting "track 1" mutes that same
    // instrument slot in every one of the song's patterns), not just the
    // one pattern whose button was clicked. This relies on track ids being
    // assigned consistently pattern-to-pattern within a song (see
    // handleAddTrack - each pattern's  tracks are numbered 1, 2, ... in
    // the order they were added), the same assumption the rest of the app
    // already leans on for a song's patterns to read as "the same
    // instruments, different notes."
    const mutedTrackIds = ref(loadMutedMusicTrackIds());
    const mutedTrackKey = (song, track) => `${song.id}:${track.id}`;
    const explicitlyMutedTrack = (song, track) => !!mutedTrackIds.value[mutedTrackKey(song, track)];

    // Which instrument rows are soloed - see isMusicTrackMuted's
    // comment (hooks/project.js) for why this is a separate set from
    // mutedTrackIds rather than folded into it. Song-scoped for the same
    // reason as mutedTrackIds above.
    const soloedTrackIds = ref(loadSoloedMusicTrackIds());
    const soloedTrackKey = (song, track) => `${song.id}:${track.id}`;
    const isTrackSoloed = (song, track) => !!soloedTrackIds.value[soloedTrackKey(song, track)];

    // A track's REAL, effective muted state, used everywhere actual
    // playback/note-color decisions are made (schedulePattern's
    // isTrackMuted callback in utils/music-playback.js, patternCellStyle's
    // note-dimming) - see isMusicTrackMuted in hooks/project.js (shared with
    // the ROM generator, so the compiled output honors the exact same
    // mute/solo state as this tab's  preview) for the actual solo-
    // overrides-mute formula.
    const isTrackMuted = (song, pattern, track) =>
      isMusicTrackMuted(mutedTrackIds.value, soloedTrackIds.value, song, pattern, track);

    // Re-applies every track's  EFFECTIVE muted state (see isTrackMuted)
    // to whatever's currently playing, not just the next pattern/song play
    // - see setTrackMuted's  comment. Needed on any mute OR solo toggle,
    // for every track in the pattern (not just the one just clicked) since
    // toggling solo on one track changes every other track's  effective
    // state too. Only reaches the pattern whose button was clicked
    // (same pre-existing limitation as before this became song-scoped) -
    // if a DIFFERENT pattern in the same song happens to be mid-playback
    // right now (e.g. as part of a playing Sequence), its  live audio
    // isn't retroactively touched, only what schedulePattern reads next
    // time that pattern is (re)scheduled.
    const applyLiveTrackMuteState = (song, pattern) => {
      (pattern.tracks || []).forEach((track) => setTrackMuted(pattern, track, isTrackMuted(song, pattern, track)));
    };

    const handleToggleTrackMute = (song, pattern, track) => {
      const key = mutedTrackKey(song, track);
      mutedTrackIds.value = {...mutedTrackIds.value, [key]: !mutedTrackIds.value[key]};
      localStorage.setItem(MUTED_MUSIC_TRACKS_KEY, JSON.stringify(mutedTrackIds.value));
      applyLiveTrackMuteState(song, pattern);
    };

    const handleToggleTrackSolo = (song, pattern, track) => {
      const key = soloedTrackKey(song, track);
      soloedTrackIds.value = {...soloedTrackIds.value, [key]: !soloedTrackIds.value[key]};
      localStorage.setItem(SOLOED_MUSIC_TRACKS_KEY, JSON.stringify(soloedTrackIds.value));
      applyLiveTrackMuteState(song, pattern);
    };

    // Clipboard for one instrument's placed notes (see handleCopyTrack/
    // handlePasteTrack) - shared across every pattern/song, so a rhythm can
    // be copied from one instrument onto another (in the same or a
    // different pattern) without touching the target's  instrument/
    // channel assignment. null until the first copy.
    const copiedTrackNotes = ref(null);
    const handleCopyTrack = (track) => {
      copiedTrackNotes.value = structuredClone(track.notes || []);
    };
    const handlePasteTrack = (track) => {
      if (!copiedTrackNotes.value) return;
      track.notes = structuredClone(copiedTrackNotes.value);
      handleChildChange();
      forceUpdate();
    };

    const handleAddTrack = (pattern) => {
      const maxId = max(pattern.tracks.map((o) => o.id)) || 0;
      const firstSoundEffectId = soundEffects().length ? soundEffects()[0].id : 1;
      const newTrack = emptyTrack(maxId + 1, firstSoundEffectId);
      pattern.tracks.push(newTrack);
      setActiveTrack(pattern, newTrack);
      handleChildChange();
      forceUpdate();
    };

    const handleDeleteTrack = (pattern, track) => {
      pattern.tracks = pattern.tracks.filter(({id}) => id != track.id);
      if (activeTrackIdsRef.value[pattern.id] === track.id) {
        setActiveTrack(pattern, pattern.tracks[0] || {id: null});
      }
      handleChildChange();
      forceUpdate();
    };

    // song.sequence is stored as {id, patternId, count} groups (see
    // DEFAULT_SONGS/normalizeSequenceGroups in blocks/music.js) - one
    // resizable Sequence chip per group, count > 1 meaning that pattern
    // repeats that many times in a row (see handleSequenceResizeStart)
    // instead of making the user add the same pattern over and over. A
    // fresh Add adds to the LAST group's  count instead of always
    // pushing a new one whenever it already matches, so repeatedly picking
    // the same pattern from the dropdown behaves the same as dragging the
    // resize handle would.
    // A chip's "id" IS its current 1-based position in song.sequence -
    // not a separate, permanent identity tracked alongside position (an
    // earlier version of this kept the two as distinct values, one stable
    // across reordering and one just for display - reverted at the user's
    // explicit request in favor of a single number that always means
    // "position right now"). Called after every mutation that can change
    // ANY chip's  position (add, remove, reorder) so id never drifts out
    // of sync with where a chip actually sits - existing lookups elsewhere
    // in this file (handleRemoveSequenceGroup, the resize/drag handlers)
    // keep matching by "id" completely unchanged, since id and position are
    // now simply the same number.
    const renumberSequenceIds = (song) => {
      song.sequence.forEach((group, index) => {
        group.id = index + 1;
      });
    };

    const handleAddSequenceStep = (song, patternId) => {
      if (patternId == null) return;
      const last = song.sequence[song.sequence.length - 1];
      if (last && last.patternId === patternId) {
        last.count++;
      } else {
        song.sequence.push({id: song.sequence.length + 1, patternId, count: 1});
      }
      handleChildChange();
      forceUpdate();
    };

    const handleRemoveSequenceGroup = (song, group) => {
      song.sequence = song.sequence.filter(({id}) => id !== group.id);
      renumberSequenceIds(song);
      handleChildChange();
      forceUpdate();
    };

    // Roughly one chip's  width in px - drags are snapped to whole
    // multiples of this (see handleSequenceResizeStart), matching the
    // "1x long, 2x long, 3x long" whole-repeat-only requirement rather
    // than free-form pixel widths that wouldn't map onto a real repeat
    // count at all.
    // The playlist (see MUSIC-SEQUENCER-PLAN.md): one lane per channel the kernel has (the choices of the Channel dropdown), the song's clips on
    // them from their start step (steps of the song's tempo), as wide as they play (a pattern with a tempo of the pattern is wider or narrower). A
    // song made before the playlist shows its sequence as clips on lane 0, one after the other; its first change here stores them as the
    // song's clips (song.clips), which the ROM then plays (see resolveProjectMusic). A clip's ID is its place in the song's clips (1 = first),
    // as the sequence chips' were, for the "When sequence chip ... has finished playing" blocks.
    const PLAYLIST_STEP_PX = 10;
    const MAX_CLIP_REPEATS = 16;
    const playlistLanes = () => channelOptions().map(([text, value]) => ({text, value: Number(value)}));
    const clipPatternSteps = (song, patternId) => patternSongSteps(song, (song.patterns || []).find(({id}) => `${id}` === `${patternId}`));
    // A channel or lane the kernel does not have (2 or 3 stored under DPC+, then the project made PXE, which has channels 0 and 1) is shown as channel
    // 0, where the build plays it; the stored value is kept (see storeClips, and a row's Channel select), so it is back under DPC+.
    const shownLane = (lane) => (playlistLanes().some(({value}) => value === Number(lane)) ? Number(lane) : 0);
    const playlistClips = (song) => songClips(song).map((clip, index) => ({...clip, lane: shownLane(clip.lane), storedLane: clip.lane, index}));
    // A clip as it is being dragged (moved or made to repeat more or fewer times), shown where it would go.
    const playlistDrag = ref(null);
    const shownClip = (song, clip) => {
      const drag = playlistDrag.value;
      return drag && drag.songId === song.id && drag.index === clip.index ? {...clip, start: drag.start, lane: drag.lane, count: drag.count, length: drag.length} : clip;
    };
    const clipsOnLane = (song, lane) => playlistClips(song).map((clip) => shownClip(song, clip)).filter((clip) => clip.lane === lane);
    // (How long a clip plays: its whole plays, or its length when it is cut short, see clipParts.)
    const clipSteps = (song, clip) => {
      const whole = clipPatternSteps(song, clip.patternId) * clip.count;
      return clip.length > 0 ? Math.min(clip.length, whole) : whole;
    };
    const clipEnd = (song, clip) => clip.start + clipSteps(song, clip);
    // The toolbar's zoom (25% to 1600% of 10px a step, a page setting kept as the piano roll's is), its snap (a dragged clip starts on a
    // slice of a step, the slices per step beside it; off: anywhere, to the 1/32 step of a note's length) and Undo and Redo (the clips'
    // changes are kept with the moves and deletes of songs, see storeClips).
    const SEQUENCER_ZOOM_KEY = 'vcs-game-maker.sequencerZoom';
    const sequencerZoomStored = ref(clampPianoRollZoom(parseFloat(localStorage.getItem(SEQUENCER_ZOOM_KEY))));
    const sequencerZoom = computed({
      get: () => sequencerZoomStored.value,
      set: (value) => {
        sequencerZoomStored.value = clampPianoRollZoom(value);
        localStorage.setItem(SEQUENCER_ZOOM_KEY, `${sequencerZoomStored.value}`);
      },
    });
    const playlistStepPx = () => PLAYLIST_STEP_PX * sequencerZoom.value;
    const stepSequencerZoom = (direction) => {
      sequencerZoom.value = direction > 0 ? sequencerZoom.value * 1.25 : sequencerZoom.value / 1.25;
    };
    // (Fit: the song's clips, to the end of the last one, fill the width the lanes have beside their labels.)
    const PLAYLIST_LABEL_PX = 84;
    const handleFitSequencerZoom = (song) => {
      const el = document.querySelector(`[data-song-id="${song.id}"] .playlist-scroll`);
      const steps = Math.max(16, ...playlistClips(song).map((clip) => clipEnd(song, clip)));
      if (!el) return;
      sequencerZoom.value = Math.max(1, el.clientWidth - PLAYLIST_LABEL_PX - 8) / (steps * PLAYLIST_STEP_PX);
    };
    const sequencerSnapEnabled = ref(true);
    const sequencerSubdivision = ref(1);
    const snapClipStart = (start) => {
      const slices = sequencerSnapEnabled.value ? Number(sequencerSubdivision.value) || 1 : LENGTH_UNITS_PER_STEP;
      return Math.max(0, Math.round(start * slices) / slices);
    };
    // The Sequencer's playhead: a line across the ruler and the lanes where the song is (see getSongPlaybackStep), on the song playing,
    // moved every frame by setting it on its elements (a Vue update would draw the whole grid again).
    // (Used by the playback polling, further down, which can start while this is set up: declared before it.)
    const placeSequencerPlayhead = (step) => {
      document.querySelectorAll('.playlist-playhead').forEach((element) => {
        const shown = step !== null && playingSongId.value != null && `${playingSongId.value}` === element.getAttribute('data-playhead-song');
        element.style.display = shown ? 'block' : 'none';
        if (shown) element.style.transform = `translateX(${step * playlistStepPx() - 1}px)`;
      });
    };
    const handleSequencerUndo = () => tryUndoReorder();
    const handleSequencerRedo = () => tryRedoReorder();
    // How many steps the lanes show: the song and 64 steps past its last clip (room to drag clips along), at least 256; wider than the frame,
    // so the lanes scroll sideways with a scrollbar as the piano roll does (its grid goes on to the longest pattern length).
    const PLAYLIST_MIN_STEPS = 256;
    const PLAYLIST_ROOM_STEPS = 64;
    const playlistSteps = (song) => Math.max(PLAYLIST_MIN_STEPS,
        Math.ceil((Math.max(0, ...playlistClips(song).map((clip) => clipEnd(song, clip))) + PLAYLIST_ROOM_STEPS) / 16) * 16);
    // (At least as wide as the song; wider to fill the frame, see .playlist-lane.)
    const playlistTrackStyle = (song) => ({minWidth: `${playlistSteps(song) * playlistStepPx()}px`});
    // The grid, as the piano roll's: a column a step (a ruler mark's steps when the steps are closer than 6px), a line at each, every other
    // column tinted. The ruler has a cell a column with its number centred (the piano roll's step header) when the cells are wide enough for
    // it, else a number every 16 steps (64 zoomed out further). Its cells go on past the song, as far as a wide frame shows (the ruler hides
    // what is past its end).
    const playlistMarkSteps = () => [1, 4, 16, 64].find((steps) => steps * playlistStepPx() >= 8) || 64;
    const playlistColumnSteps = () => (playlistStepPx() >= 6 ? 1 : playlistMarkSteps());
    const playlistLabelSteps = () => (16 * playlistStepPx() >= 28 ? 16 : 64);
    const PLAYLIST_RULER_MIN_PX = 4096;
    const playlistRulerMarks = (song) => {
      const every = playlistColumnSteps();
      const cellPx = every * playlistStepPx();
      const centred = cellPx >= 18;
      const count = Math.ceil(Math.max(playlistSteps(song) * playlistStepPx(), PLAYLIST_RULER_MIN_PX) / cellPx);
      return Array.from({length: count}, (_, i) => i * every).map((step) => ({
        step, left: `${step * playlistStepPx()}px`, width: `${cellPx}px`, centred, label: centred || step % playlistLabelSteps() === 0,
      }));
    };
    // The lanes' height: a row of the piano roll's (20px) collapsed. The drag handle under them sets every lane's (spread over the lanes, so
    // the area grows by the drag) and clears the flips; a double-click on a lane's label flips that lane: collapsed when the others are tall,
    // else tall (the last tall height the handle set, 64px before one). A lane 40px or taller shows its clips' notes. Page settings, kept as
    // the zoom is.
    const PLAYLIST_ROW_PX = 20;
    const PLAYLIST_NOTES_MIN_PX = 40;
    const PLAYLIST_LANE_MAX_PX = 200;
    const PLAYLIST_LANE_HEIGHT_KEY = 'vcs-game-maker.sequencerLaneHeight';
    const PLAYLIST_TALL_HEIGHT_KEY = 'vcs-game-maker.sequencerTallHeight';
    const clampLaneHeight = (value) => (Number.isFinite(value) ? Math.round(Math.min(PLAYLIST_LANE_MAX_PX, Math.max(PLAYLIST_ROW_PX, value))) : null);
    const playlistLaneHeight = ref(clampLaneHeight(parseFloat(localStorage.getItem(PLAYLIST_LANE_HEIGHT_KEY))) || PLAYLIST_ROW_PX);
    const playlistTallHeight = ref(Math.max(PLAYLIST_NOTES_MIN_PX,
        clampLaneHeight(parseFloat(localStorage.getItem(PLAYLIST_TALL_HEIGHT_KEY))) || 64));
    const playlistFlippedLanes = ref([]);
    const playlistLaneHeightOf = (lane) => {
      if (!playlistFlippedLanes.value.includes(lane)) return playlistLaneHeight.value;
      return playlistLaneHeight.value >= PLAYLIST_NOTES_MIN_PX ? PLAYLIST_ROW_PX : playlistTallHeight.value;
    };
    const playlistNotesShown = (lane) => playlistLaneHeightOf(lane) >= PLAYLIST_NOTES_MIN_PX;
    const togglePlaylistLane = (lane) => {
      const flipped = playlistFlippedLanes.value;
      playlistFlippedLanes.value = flipped.includes(lane) ? flipped.filter((other) => other !== lane) : [...flipped, lane];
    };
    const startPlaylistResize = (event) => {
      const startY = event.clientY;
      const startHeight = playlistLaneHeight.value;
      const lanes = Math.max(1, playlistLanes().length);
      playlistFlippedLanes.value = [];
      const handleMove = (moveEvent) => {
        playlistLaneHeight.value = clampLaneHeight(startHeight + (moveEvent.clientY - startY) / lanes);
        if (playlistLaneHeight.value >= PLAYLIST_NOTES_MIN_PX) playlistTallHeight.value = playlistLaneHeight.value;
      };
      const handleUp = () => {
        window.removeEventListener('mousemove', handleMove);
        window.removeEventListener('mouseup', handleUp);
        localStorage.setItem(PLAYLIST_LANE_HEIGHT_KEY, `${playlistLaneHeight.value}`);
        localStorage.setItem(PLAYLIST_TALL_HEIGHT_KEY, `${playlistTallHeight.value}`);
      };
      window.addEventListener('mousemove', handleMove);
      window.addEventListener('mouseup', handleUp);
    };
    // A clip's notes, as FL Studio's playlist shows them: a bar for each note of each repeat (every instrument row of the pattern), across at
    // its step and as long as it plays, up and down by its pitch between the pattern's lowest and highest, under the clip's name.
    const PLAYLIST_NOTE_TOP_PX = 15;
    const MAX_CLIP_NOTE_BARS = 1500;
    const clipNoteBars = (song, clip) => {
      const pattern = (song.patterns || []).find(({id}) => `${id}` === `${clip.patternId}`);
      if (!pattern) return [];
      const notes = (pattern.tracks || []).flatMap((track) => (track.notes || []).filter((note) => Number.isFinite(note.midi)));
      if (!notes.length) return [];
      const stepCount = pattern.stepCount || DEFAULT_PATTERN_STEPS;
      const unitPx = (clipPatternSteps(song, clip.patternId) / stepCount) * playlistStepPx() / LENGTH_UNITS_PER_STEP;
      const repeatUnits = stepCount * LENGTH_UNITS_PER_STEP;
      const lowest = Math.min(...notes.map((note) => note.midi));
      const highest = Math.max(...notes.map((note) => note.midi));
      const pitches = highest - lowest + 1;
      const area = Math.max(4, playlistLaneHeightOf(clip.lane) - PLAYLIST_NOTE_TOP_PX - 4);
      const barHeight = Math.max(1, Math.min(4, area / pitches));
      const rowPx = pitches > 1 ? (area - barHeight) / (pitches - 1) : 0;
      const bars = [];
      const endUnits = clipSteps(song, clip) / clipPatternSteps(song, clip.patternId) * repeatUnits;
      for (let repeat = 0; repeat < clip.count && bars.length < MAX_CLIP_NOTE_BARS; repeat++) {
        notes.filter((note) => repeat * repeatUnits + note.step < endUnits).forEach((note, i) => {
          bars.push({key: `${repeat}:${i}`, style: {
            left: `${(repeat * repeatUnits + note.step) * unitPx}px`,
            width: `${Math.max(1, note.length * unitPx - 1)}px`,
            top: `${PLAYLIST_NOTE_TOP_PX + (highest - note.midi) * rowPx}px`,
            height: `${barHeight}px`,
          }});
        });
      }
      return bars.slice(0, MAX_CLIP_NOTE_BARS);
    };
    const clipOverlaps = (song, clips, clip) => clips.some((other) => other.index !== clip.index && other.lane === clip.lane &&
      other.start < clipEnd(song, clip) && clip.start < clipEnd(song, other));
    const clipBlocked = (song, clip) => clipOverlaps(song, playlistClips(song).map((other) => shownClip(song, other)), clip);
    // The clip the song is playing (the one the playhead is in).
    const clipPlaying = (song, clip) => playingSongId.value === song.id && !!playbackHead.value && playbackHead.value.sequenceIndex === clip.index;
    const clipStyle = (song, clip) => ({
      left: `${clip.start * playlistStepPx()}px`,
      width: `${Math.max(0.25, clipSteps(song, clip)) * playlistStepPx()}px`,
      background: patternSequenceColor(clip.patternId),
    });
    // The song's clips stored (and the change kept for Undo and Redo).
    const storeClips = (song, clips) => {
      const before = JSON.stringify(song.clips && song.clips.length ? song.clips : []);
      const after = clips.map(({lane, storedLane, patternId, start, count, length}, i) => ({id: i + 1,
        lane: storedLane !== undefined && shownLane(storedLane) === lane ? storedLane : lane, patternId, start, count, ...(length > 0 ? {length} : {})}));
      const restore = (json) => {
        Vue.set(song, 'clips', JSON.parse(json));
        handleChildChange();
        forceUpdate();
      };
      restore(JSON.stringify(after));
      const afterJson = JSON.stringify(after);
      recordReorder({undo: () => restore(before), redo: () => restore(afterJson), isCurrent: () => JSON.stringify(song.clips) === afterJson});
    };
    // A clip dragged by its body moves along its lane (by steps) or to the lane under the pointer; by its right edge it repeats more or
    // fewer times. It cannot go where it would overlap a clip of that lane. A press without a move edits the clip's pattern.
    const handleClipPointerDown = (song, clip, event, mode = 'move') => {
      event.preventDefault();
      event.stopPropagation();
      const startX = event.clientX;
      const startY = event.clientY;
      playlistDrag.value = {songId: song.id, index: clip.index, start: clip.start, lane: clip.lane, count: clip.count, length: clip.length, moved: false};
      const laneUnder = (moveEvent) => {
        const element = document.elementFromPoint(moveEvent.clientX, moveEvent.clientY);
        const laneElement = element && element.closest('[data-playlist-lane]');
        return laneElement ? Number(laneElement.getAttribute('data-playlist-lane')) : null;
      };
      const handleMove = (moveEvent) => {
        const dx = moveEvent.clientX - startX;
        const moved = playlistDrag.value.moved || Math.abs(dx) > 3 || Math.abs(moveEvent.clientY - startY) > 3;
        const steps = dx / playlistStepPx();
        if (mode === 'move') {
          const lane = laneUnder(moveEvent);
          playlistDrag.value = {...playlistDrag.value, moved, start: snapClipStart(clip.start + steps), lane: lane === null ? playlistDrag.value.lane : lane};
        } else {
          // (The right edge: the clip's length on the snap, from one slice to MAX_CLIP_REPEATS plays; the plays it starts as its count, and
          // a length only when it ends before its last play is over.)
          const per = clipPatternSteps(song, clip.patternId);
          const slice = 1 / (sequencerSnapEnabled.value ? Number(sequencerSubdivision.value) || 1 : LENGTH_UNITS_PER_STEP);
          const length = Math.min(per * MAX_CLIP_REPEATS, Math.max(slice, snapClipStart(clipSteps(song, clip) + steps)));
          const count = Math.max(1, Math.ceil(length / per - 1e-6));
          playlistDrag.value = {...playlistDrag.value, moved, count, length: length < per * count - 1e-6 ? length : undefined};
        }
      };
      const handleUp = () => {
        window.removeEventListener('mousemove', handleMove);
        window.removeEventListener('mouseup', handleUp);
        const drag = playlistDrag.value;
        playlistDrag.value = null;
        if (!drag || !drag.moved) {
          // (A click edits the clip's pattern; while the song plays, it plays on from the clip, as a sequence chip did.)
          if (mode !== 'move') return;
          if (playingSongId.value === song.id) handlePlaySong(song, clip.index);
          // (The clip's pattern in the Pattern Editor's piano roll: the editor opened when it is collapsed, the pattern found by its id
          // as a number or text, the zoom fitted once the roll is drawn.)
          const pattern = (song.patterns || []).find(({id}) => `${id}` === `${clip.patternId}`);
          if (!pattern) return;
          if (isPatternCollapsed(song, pattern)) togglePatternCollapsed(song, pattern);
          setActivePattern(song, pattern.id);
          fitZoomWhenShown(song.id);
          return;
        }
        const clips = playlistClips(song);
        const changed = {...clips[clip.index], start: drag.start, lane: drag.lane, count: drag.count, length: drag.length};
        if (clipOverlaps(song, clips, changed)) return;
        storeClips(song, clips.map((other) => (other.index === clip.index ? changed : other)));
      };
      window.addEventListener('mousemove', handleMove);
      window.addEventListener('mouseup', handleUp);
    };
    const handleRemoveClip = (song, clip) => {
      storeClips(song, playlistClips(song).filter((other) => other.index !== clip.index));
    };
    // A pattern added from the menu goes at the end of the lane chosen beside it.
    const playlistAddLane = ref(0);
    const handleAddClip = (song, patternId) => {
      if (patternId == null) return;
      const lane = playlistLanes().some(({value}) => value === playlistAddLane.value) ? playlistAddLane.value : 0;
      const clips = playlistClips(song);
      const start = Math.max(0, ...clips.filter((clip) => clip.lane === lane).map((clip) => clipEnd(song, clip)));
      storeClips(song, [...clips, {lane, patternId, start, count: 1, index: clips.length}]);
    };

    const SEQUENCE_CHIP_UNIT_WIDTH = 64;

    // {songId, groupId, startCount, previewCount} of whichever chip is
    // currently being resize-dragged, or null - previewCount is the LIVE
    // (not yet committed) repeat count while dragging, read by
    // sequenceGroupPreviewCount/sequenceGroupChipStyle below so the chip's
    // label/width visibly track the drag before it's released; the
    // group's real count is only actually written once on mouseup (see
    // handleSequenceResizeStart), same "commit on release, preview during
    // the gesture" split the Length (steps) resize handle elsewhere on
    // this tab already uses.
    const sequenceResize = ref(null);
    const sequenceGroupPreviewCount = (song, group) =>
      sequenceResize.value && sequenceResize.value.songId === song.id &&
        sequenceResize.value.groupId === group.id ?
        sequenceResize.value.previewCount : group.count;
    const sequenceGroupChipStyle = (song, group) => {
      const count = sequenceGroupPreviewCount(song, group);
      return count > 1 ? {minWidth: `${count * 56}px`} : {};
    };
    // A lighter tint of the chip's  color (see patternSequenceColor),
    // not a fixed grey - reads as part of the same chip rather than an
    // unrelated control bolted on next to it, while still being visibly a
    // different (lighter) shade so the drag affordance itself doesn't get
    // lost against a same-color chip.
    const sequenceGroupHandleStyle = (group) =>
      ({background: mixColorWithWhite(patternSequenceColor(group.patternId), 45)});

    // Dragging this handle grows/shrinks how many times in a row this
    // pattern repeats, snapped to whole repeats (see
    // SEQUENCE_CHIP_UNIT_WIDTH) - a plain window-level mousemove/mouseup
    // drag, not the HTML5 draggable API the chips themselves use for
    // reordering (see sequenceChipListeners below), since this needs
    // continuous pointer-position tracking rather than drop-target
    // semantics. preventDefault on mousedown (and the handle's
    // draggable="false" in the template) keeps this from also kicking off
    // a native chip-reorder drag, since the handle sits inside the same
    // draggable wrap.
    const handleSequenceResizeStart = (song, group, event) => {
      event.preventDefault();
      event.stopPropagation();
      const startX = event.clientX;
      sequenceResize.value = {songId: song.id, groupId: group.id, startCount: group.count, previewCount: group.count};
      const handleMove = (moveEvent) => {
        const deltaCount = Math.round((moveEvent.clientX - startX) / SEQUENCE_CHIP_UNIT_WIDTH);
        const previewCount = Math.max(1, sequenceResize.value.startCount + deltaCount);
        if (sequenceResize.value.previewCount !== previewCount) {
          sequenceResize.value = {...sequenceResize.value, previewCount};
        }
      };
      const handleUp = () => {
        window.removeEventListener('mousemove', handleMove);
        window.removeEventListener('mouseup', handleUp);
        const resize = sequenceResize.value;
        sequenceResize.value = null;
        if (!resize || resize.previewCount === resize.startCount) return;
        const target = song.sequence.find(({id}) => id === resize.groupId);
        if (!target) return;
        target.count = resize.previewCount;
        handleChildChange();
        forceUpdate();
      };
      window.addEventListener('mousemove', handleMove);
      window.addEventListener('mouseup', handleUp);
    };

    // Drag-and-drop reordering for one song's  Sequence chips - not built
    // on hooks/drag-reorder.js's  useDragReorder, since that hook's
    // draggedIndex/dragOverIndex refs assume exactly one reorderable list
    // exists at a time, and every song's sequence is independently
    // reorderable. The songId in this state is a holdover from when every
    // song was rendered as its card at once (see git history) - only
    // the single active song's sequence can ever be dragged now, but
    // keeping it costs nothing and avoids a wider rename. The whole chip is
    // the drag handle (not a separate strip like a song card's used to
    // have) since, unlike that card, a chip has no text field or other
    // free-form click-and-drag-to-select content for `draggable` to
    // conflict with.
    const draggedSequenceStep = ref(null);
    // {songId, groupId, side} - groupId identifies which Sequence group
    // (see blocks/music.js's {id, patternId, count} shape) is being
    // dragged toward, side is 'before' or 'after', which HALF of that chip
    // the pointer is currently over (see dragOverSideFor below) - a chip
    // being dragged toward doesn't just mean "insert before it" the way a
    // single-index version would always draw its highlight; a chip dragged
    // to a position AFTER a target needs the highlight (and the actual drop) to
    // land on that target's  right side, not its left.
    const dragOverSequenceStep = ref(null);
    const isSequenceStepDragging = (song, group) =>
      !!draggedSequenceStep.value &&
      draggedSequenceStep.value.songId === song.id && draggedSequenceStep.value.groupId === group.id;
    const isSequenceStepDragOver = (song, group) =>
      !!dragOverSequenceStep.value &&
      dragOverSequenceStep.value.songId === song.id && dragOverSequenceStep.value.groupId === group.id &&
      !isSequenceStepDragging(song, group);
    // Which side of this chip's  highlight to show, for the template's
    // :class binding - null when this chip isn't the current drag-over
    // target at all (see isSequenceStepDragOver above, which this reuses
    // so the two never disagree).
    const sequenceDragOverSide = (song, group) =>
      isSequenceStepDragOver(song, group) ? dragOverSequenceStep.value.side : null;
    // Left half of the chip's  bounding box means "insert before it",
    // right half means "insert after it" - the same halfway-point
    // convention most drag-reorder UIs use (e.g. a Kanban board's
    // card-drop indicator), so the highlight always lands on whichever
    // side the pointer is actually closer to instead of unconditionally
    // always showing "before".
    const dragOverSideFor = (event) => {
      const rect = event.currentTarget.getBoundingClientRect();
      return (event.clientX - rect.left) < rect.width / 2 ? 'before' : 'after';
    };
    // Dragging a chip moves its  group object within song.sequence - a
    // repeated chip (count > 1) is still just ONE array entry (see
    // blocks/music.js's {id, patternId, count} shape), so this is a
    // plain single-item move, same as before repeat groups existed.
    const sequenceChipListeners = (song, group) => ({
      dragstart: (event) => {
        event.stopPropagation();
        draggedSequenceStep.value = {songId: song.id, groupId: group.id};
        event.dataTransfer.effectAllowed = 'move';
        // Same Firefox requirement as hooks/drag-reorder.js's
        // dragHandleListeners - the value itself is never read back.
        event.dataTransfer.setData('text/plain', String(group.id));
      },
      dragend: (event) => {
        event.stopPropagation();
        draggedSequenceStep.value = null;
        dragOverSequenceStep.value = null;
      },
      dragover: (event) => {
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = 'move';
        // dragover fires continuously (many times a second) for as long as
        // the pointer sits over this chip, not just once on entry - only
        // actually writing the ref when the target (groupId OR which half
        // of it - see dragOverSideFor) changed, not every single tick,
        // avoids creating a brand new object, and the resulting
        // full-component reactive re-render (piano roll grid included),
        // dozens of times a second even while the pointer sits still.
        // Confirmed as the cause of a very long, increasing lag between
        // dropping and the reorder actually landing - the drop handler
        // itself was fine, it was just queued behind a huge backlog of
        // these redundant re-renders.
        const side = dragOverSideFor(event);
        const current = dragOverSequenceStep.value;
        if (!current || current.songId !== song.id || current.groupId !== group.id || current.side !== side) {
          dragOverSequenceStep.value = {songId: song.id, groupId: group.id, side};
        }
      },
      dragleave: (event) => {
        event.stopPropagation();
        // A chip's  child elements (its label, the close icon) are
        // still part of this same wrap div visually, but the browser
        // fires dragleave/dragenter at every element boundary crossing,
        // including moving from the wrap onto one of its  children -
        // relatedTarget is where the pointer actually went, so this skips
        // treating that as a real "left the chip" and only clears the
        // drag-over highlight once the pointer is genuinely outside it.
        if (event.currentTarget.contains(event.relatedTarget)) return;
        if (isSequenceStepDragOver(song, group) || isSequenceStepDragging(song, group)) {
          dragOverSequenceStep.value = null;
        }
      },
      drop: (event) => {
        event.preventDefault();
        event.stopPropagation();
        const from = draggedSequenceStep.value;
        draggedSequenceStep.value = null;
        dragOverSequenceStep.value = null;
        if (!from || from.songId !== song.id || from.groupId === group.id) return;
        // Computed fresh off the actual drop event's  pointer position
        // (not read back off dragOverSequenceStep) so the drop always
        // matches exactly what the highlight it lands on last showed, even
        // in the (browser-dependent) edge case where a final dragover
        // right before the drop didn't get a chance to update that ref.
        const side = dragOverSideFor(event);
        const sequence = song.sequence.slice();
        const fromIndex = sequence.findIndex(({id}) => id === from.groupId);
        const targetIndex = sequence.findIndex(({id}) => id === group.id);
        if (fromIndex === -1 || targetIndex === -1) return;
        // Where the dragged chip should land, in terms of the ORIGINAL
        // (pre-removal) array's  indices: right before the target for
        // 'before', right after it for 'after'. Removing the dragged chip
        // first shifts every index after its  OLD position left by
        // one, so that has to be corrected for before this target
        // position is actually used to splice it back in - see
        // dragOverSideFor's  comment for why "before/after a target"
        // is tracked at all instead of always inserting before it.
        let insertAt = side === 'after' ? targetIndex + 1 : targetIndex;
        if (fromIndex < insertAt) insertAt--;
        if (insertAt === fromIndex) return;
        const before = song.sequence.slice();
        const [moved] = sequence.splice(fromIndex, 1);
        sequence.splice(insertAt, 0, moved);
        song.sequence = sequence;
        renumberSequenceIds(song);
        handleChildChange();
        forceUpdate();
        const after = sequence.slice();
        const restore = (order) => {
          song.sequence = order.slice();
          renumberSequenceIds(song);
          handleChildChange();
          forceUpdate();
        };
        recordReorder({
          undo: () => restore(before),
          redo: () => restore(after),
          isCurrent: () => sameItems(song.sequence, after),
        });
      },
    });

    // Only one of a pattern or a song's full sequence can be playing at a
    // time (they share the same underlying audio engine - see
    // utils/music-playback.js), so starting either one clears the other.
    // Backed by usePlaybackStatusState's  module-level refs (not plain
    // local ones) for the same "survives Vue Router destroying/recreating
    // this component" reason activePatternIdsRef/activeTrackIdsRef above
    // already need it - see that hook's  comment.
    const {playingPatternIdRef: playingPatternId, playingSongIdRef: playingSongId} = usePlaybackStatusState();

    // {patternId, elapsedUnits} of whatever's currently playing (either a
    // single pattern or one step of a song's sequence), or null - drives the
    // piano roll's  moving playhead (see patternCellStyle) and the
    // Sequence list's playing-pattern highlight (see isSequenceGroupPlaying).
    // Polled via requestAnimationFrame rather than pushed from
    // music-playback.js, since that module only knows AudioContext time, not
    // Vue reactivity - this is the one place that bridges the two, and only
    // while something's actually playing (see startPlaybackHeadPolling).
    const playbackHead = ref(null);
    let playbackHeadFrame = null;
    const stopPlaybackHeadPolling = () => {
      if (playbackHeadFrame != null) {
        window.cancelAnimationFrame(playbackHeadFrame);
        playbackHeadFrame = null;
      }
      playbackHead.value = null;
      placeSequencerPlayhead(null);
    };
    // Every change to playbackHead re-renders the whole piano roll (thousands
    // of cells), so it is only updated when the playhead has actually moved to
    // another slice (the playhead is drawn snapped to slices - see
    // playheadSliceLayer) and at most every PLAYHEAD_MIN_INTERVAL_MS, instead
    // of with a fresh object on every animation frame. A move to another
    // pattern or sequence chip is applied at once.
    const PLAYHEAD_MIN_INTERVAL_MS = 100;
    let lastPlaybackHeadUpdate = 0;
    const startPlaybackHeadPolling = () => {
      const tick = () => {
        const head = getPlaybackHead();
        const previous = playbackHead.value;
        const now = window.performance.now();
        let apply = head !== previous;
        if (head && previous) {
          const slice = subdivisionUnitLength();
          const sameSegment = head.patternId === previous.patternId && head.sequenceIndex === previous.sequenceIndex;
          const sameSlice = Math.floor(head.elapsedUnits / slice) === Math.floor(previous.elapsedUnits / slice);
          apply = !sameSegment || (!sameSlice && now - lastPlaybackHeadUpdate >= PLAYHEAD_MIN_INTERVAL_MS);
        }
        if (apply) {
          playbackHead.value = head;
          lastPlaybackHeadUpdate = now;
        }
        placeSequencerPlayhead(getSongPlaybackStep());
        playbackHeadFrame = window.requestAnimationFrame(tick);
      };
      if (playbackHeadFrame == null) tick();
    };
    onBeforeUnmount(stopPlaybackHeadPolling);
    // Resumes polling immediately if playback was already active when this
    // component mounts - true the first time the Music tab is ever opened
    // during something playing, but far more commonly true on a REMOUNT
    // (navigating away and back mid-playback, see playingPatternId/
    // playingSongId's  comment): the actual audio engine kept going the
    // whole time regardless, but the PREVIOUS mount's  polling loop was
    // torn down by its  onBeforeUnmount above, so nothing was left
    // updating playbackHead - without this, the moving playhead and
    // Sequence list highlight stayed frozen/blank until the next Play
    // click, even though playingPatternId/playingSongId themselves (now
    // module-level) correctly still showed something playing.
    if (playingPatternId.value != null || playingSongId.value != null) startPlaybackHeadPolling();

    // Toggle for the auto-follow watcher just below - a page-local UI
    // preference (not persisted project data, same reasoning/mechanism as
    // ActionEditor.vue's  gridSnapEnabled), since this only affects what
    // you're LOOKING at while a song plays, never the song itself. Defaults
    // off - the icon (see the template, in the song toolbar next to the
    // Stop/Play buttons) turns it on for whoever wants the piano roll to
    // follow along automatically instead of staying on whichever pattern
    // they had open.
    const autoFollowPlayback = ref(false);

    // Makes the viewed/edited pattern follow a SONG's  playback as its
    // sequence advances from one pattern to the next - without this, the
    // piano roll (and everything scoped to activePattern, including the
    // per-sound-type valid-note graying out in patternCellClasses) stayed
    // frozen on whichever pattern was selected when Play was clicked, never
    // showing the instruments/notes actually sounding a moment later. Only
    // acts on the patternId actually changing (not every playbackHead tick,
    // which fires every animation frame) and only while a SONG (not a lone
    // pattern) is playing - setActivePattern's  shouldFollowPlayback
    // guard only fires for playingPatternId, so calling it here can't
    // accidentally start/restart pattern-only playback and fight the song.
    watch(() => playbackHead.value && playbackHead.value.patternId, (patternId) => {
      if (patternId == null || !playingSongId.value || !autoFollowPlayback.value) return;
      const song = state.value.songs.find(({id}) => id === playingSongId.value);
      if (song && activePatternId(song) !== patternId) setActivePattern(song, patternId);
    });

    // Where playback should START from next, per pattern (id -> units) - set
    // by clicking the step ruler (see handleSeekToStep), read by
    // handlePlayPattern. Deliberately separate from playbackHead (which only
    // ever reflects REAL, currently-scheduled audio, and goes null the
    // instant nothing's playing) - this needs to survive being stopped, so
    // Play can pick back up from wherever was last clicked instead of always
    // restarting at 0. Only ever holds an entry for a pattern once the user
    // has actually clicked its ruler at least once - patternDisplayedHead
    // below treats "no entry" as "nothing to show" rather than defaulting to
    // a possibly-misleading marker at step 0.
    const patternSeekUnits = ref({});

    // What the piano roll should actually show as its playhead for this
    // pattern right now - the real, live position while it's genuinely
    // playing, otherwise the "armed" position last clicked on its ruler (if
    // any), otherwise nothing at all. Centralizing this (rather than
    // patternCellStyle checking playbackHead/patternSeekUnits separately)
    // keeps the "which one wins" precedence in exactly one place.
    const patternDisplayedHead = (pattern) => {
      if (playbackHead.value && playbackHead.value.patternId === pattern.id) {
        return {elapsedUnits: playbackHead.value.elapsedUnits, live: true};
      }
      const armed = patternSeekUnits.value[pattern.id];
      return armed == null ? null : {elapsedUnits: armed, live: false};
    };

    const handlePlayPattern = (song, pattern, startUnits = patternSeekUnits.value[pattern.id] ?? 0) => {
      playingSongId.value = null;
      playingPatternId.value = pattern.id;
      startPlaybackHeadPolling();
      playPattern(song, pattern, soundEffects(), {
        // schedulePattern (utils/music-playback.js) calls this back as
        // (pattern, track) - song is bound here via closure since mute/solo
        // state is now keyed by song, not just pattern (see isTrackMuted's
        // comment).
        isTrackMuted: (p, track) => isTrackMuted(song, p, track),
        startUnits,
        onDone: () => {
          if (playingPatternId.value === pattern.id) {
            playingPatternId.value = null;
            stopPlaybackHeadPolling();
          }
        },
      });
    };

    // Clicking the piano roll's  step ruler (see the template) always
    // arms that position as where Play will start from next (see
    // handlePlayPattern's  default, and patternDisplayedHead, which shows
    // it as a static playhead marker until playback actually catches up to
    // or passes it) - and, if this pattern is ALREADY playing, also seeks
    // there immediately rather than waiting for the next Play click.
    // clickedSliceOffsetUnits reuses the exact same "which slice within the
    // step was clicked" logic a click on the piano roll itself uses to place
    // a note, so seeking/arming snaps to the same granularity notes do.
    const handleSeekToStep = (song, pattern, step, event) => {
      const startUnits = step * LENGTH_UNITS_PER_STEP + clickedSliceOffsetUnits(event);
      patternSeekUnits.value = {...patternSeekUnits.value, [pattern.id]: startUnits};
      if (playingPatternId.value === pattern.id) {
        handlePlayPattern(song, pattern, startUnits);
      }
    };

    // {patternId, units} of whichever ruler slice the mouse is currently
    // over - a preview of exactly where handleSeekToStep would arm/seek the
    // playhead to if clicked right now, cleared on mouseleave. Purely a
    // hover affordance (see patternDisplayedHead's  ARMED/live pair for
    // the actual playhead state this previews).
    const seekHover = ref(null);
    const handleSeekHover = (pattern, step, event) => {
      seekHover.value = {patternId: pattern.id, units: step * LENGTH_UNITS_PER_STEP + clickedSliceOffsetUnits(event)};
    };
    const handleSeekHoverLeave = () => {
      seekHover.value = null;
    };

    const handlePlaySong = (song, startIndex = 0) => {
      playingPatternId.value = null;
      playingSongId.value = song.id;
      startPlaybackHeadPolling();
      playSequence(song, soundEffects(), {
        // Same song-binding wrapper as handlePlayPattern above.
        isTrackMuted: (p, track) => isTrackMuted(song, p, track),
        startIndex,
        onDone: () => {
          if (playingSongId.value === song.id) {
            playingSongId.value = null;
            stopPlaybackHeadPolling();
          }
        },
      });
    };
    const handleStop = () => {
      stopPatternPlayback();
      playingPatternId.value = null;
      playingSongId.value = null;
      stopPlaybackHeadPolling();
    };

    // A sequence chip's  click does two things while the song's
    // sequence is mid-playback: JUMPS playback there (restarting
    // handlePlaySong at that step, the same "click seeks" affordance the
    // piano roll's  step ruler already gives a single playing pattern -
    // see handleSeekToStep) AND still switches which pattern is being
    // viewed/edited (see setActivePattern), same as a click while nothing
    // is playing - without this second part, the Instruments list below
    // kept showing whichever pattern was active before the click instead of
    // the one just jumped to, since only handlePlaySong ran.
    const handleSequenceChipClick = (song, group) => {
      if (playingSongId.value === song.id) {
        const index = song.sequence.findIndex(({id}) => id === group.id);
        handlePlaySong(song, index === -1 ? 0 : index);
      }
      setActivePattern(song, group.patternId);
    };

    // Whether THIS specific sequence GROUP (see blocks/music.js's
    // {id, patternId, count} shape - one chip, possibly repeating count > 1
    // times in a row) is the one currently sounding - only meaningful
    // during song (not lone pattern) playback, since a sequence step only
    // exists in that context. Matched by this group's  POSITION in
    // song.sequence (playSequence in music-playback.js tags every one of a
    // group's  repeats with that same position as sequenceIndex - see
    // its  comment), not by patternId alone, so a pattern used in more
    // than one separate group (e.g. an intro pattern reused later) only
    // highlights the group actually playing right now, not every group for
    // that pattern at once.
    const isSequenceGroupPlaying = (song, group) => {
      if (playingSongId.value !== song.id || !playbackHead.value) return false;
      const index = song.sequence.findIndex(({id}) => id === group.id);
      return index !== -1 && playbackHead.value.sequenceIndex === index;
    };

    // Random-but-stable per pattern (same golden-angle hue trick as
    // autoInstrumentColor, just keyed by pattern id instead of sound effect
    // id) - every chip for the SAME pattern in the Sequence list gets the
    // same color, so a repeated pattern is visually recognizable at a
    // glance, not just by its (possibly truncated/identical-looking) name.
    const patternSequenceColor = (patternId) => autoInstrumentColor(patternId);

    const patternName = (song, patternId) => {
      const pattern = song.patterns.find(({id}) => id == patternId);
      return pattern ? (pattern.name || `Pattern ${patternId}`) : `Pattern ${patternId}`;
    };

    const patternOptions = (song) => song.patterns.map(
        (pattern) => ({text: pattern.name || `Pattern ${pattern.id}`, value: pattern.id}))
        .sort((a, b) => a.text.localeCompare(b.text, undefined, {sensitivity: 'base'}));

    const stepsFor = (pattern) => pattern.stepCount || DEFAULT_PATTERN_STEPS;

    // Whether a piano-roll row is a "black key" on a real piano - shown via
    // its  label styling (see .piano-roll-label-black-key) so the row
    // list reads at a glance the same way a real keyboard's key colors do.
    // A row's  label already carries this: only a black key ever gets
    // BOTH standard spellings (see noteLabel in utils/music-notes.js, e.g.
    // "C#4/Db4"), a natural always has just the one name - cheaper than
    // re-deriving it from row.midi % 12 separately.
    const isBlackKeyRow = (row) => row.label.includes('/');

    // Only pure-tone AUDC values (see utils/music-notes.js) have a clean,
    // tunable pitch - anything else can only be triggered on/off per step,
    // via the shared "Hit" row instead of a real pitch.
    // Looked up by id through a per-render map (see renderCache below), not by
    // re-reading and re-processing the stored sound effects for every call -
    // the piano roll calls this for every cell it draws.
    const trackSoundEffect = (track) => {
      if (!renderCache.soundEffectsById) {
        renderCache.soundEffectsById = new Map(soundEffects().map((soundEffect) => [`${soundEffect.id}`, soundEffect]));
      }
      return renderCache.soundEffectsById.get(`${track.soundEffectId}`);
    };

    // The color is set on the Sound tab (see ColorSwatchPicker there) - the
    // Music tab only displays it, keyed off whichever sound effect the
    // track is currently pointed at.
    const instrumentColor = (track) => {
      let color = renderCache.instrumentColors.get(track);
      if (color === undefined) {
        color = instrumentColorFor(trackSoundEffect(track));
        renderCache.instrumentColors.set(track, color);
      }
      return color;
    };

    // Chip text color for the collapsed instrument summary below - a
    // hardcoded white (see the chip's  former "dark" prop) read poorly
    // against a light instrument color (e.g. a pale user-picked TIA color),
    // so this switches to dark text whenever the instrument's  color is
    // light enough to need it.
    const instrumentTextColor = (track) => isLightColor(instrumentColor(track)) ? '#000' : '#fff';

    // Under DPC+ the chip plays channel 0 and the TIA plays channel 1, so a channel 1 track has the notes of the TIA.
    const trackUsesTia = (track) => {
      const config = (configurationStorage && configurationStorage.value) || {};
      return config.kernel === 'dpcplus' && !config.pxe && config.enableDpcPlusAudio !== false && Number(track.channel) === 1;
    };
    // The instrument as the chip that plays the track has it (a track of the DPC+ chip plays the settings the chip has of the instrument).
    const playedSound = (track, soundEffect) => {
      const config = (configurationStorage && configurationStorage.value) || {};
      return config.kernel === 'dpcplus' && !config.pxe && config.enableDpcPlusAudio !== false && Number(track.channel) !== 1 ? dpcSettings(soundEffect) : soundEffect;
    };
    const rowIsAvailable = (track, row) => {
      const soundEffect = trackSoundEffect(track);
      if (!soundEffect) return false;
      // The notes of a voice are all the semitones of its range, whatever the console can play in tune.
      if (isVoiceInstrument(soundEffect)) return typeof row.midi === 'number' && row.midi >= VOICE_NOTE_MIN_MIDI && row.midi <= VOICE_NOTE_MAX_MIDI;
      // Hit is only meaningful for an instrument with no real tunable pitch
      // (noise/untuned types) - a tunable instrument already has
      // its  proper pitched rows, so Hit is greyed out for it instead of
      // offering a redundant, pitch-less way to trigger the same sound.
      const tia = trackUsesTia(track);
      if (row.midi === 'hit') return !soundHasTunableNotes(soundEffect, tia);
      // A frequency row: for any sound that is not a percussion sound (which only has the Hit row). On the DPC+ chip it plays the pitch
      // the TIA has for that frequency number. A sound type with in-tune notes has its piano rows as well.
      if (rawFrequencyOf(row.midi) !== null) return !soundEffect.isPercussion;
      return soundHasTunableNotes(soundEffect, tia) && audfByMidiForAudc(soundEffect.audc, tia).has(row.midi);
    };
    // Same "not available to the currently active track" check
    // patternCellClasses'  piano-roll-cell-row-unavailable already
    // applies across a row's  cells - mirrored here so the row's
    // label (see .piano-roll-label-row-unavailable) reads as unavailable
    // too, instead of looking like any other normal, playable row while
    // every cell beside it is greyed out.
    // On a voice track only the rows the chip can say are shown (the others, above its PITCH range, the Hit row and the frequency rows, are hidden): they
    // are not drawn (see shownNoteRows) but stay in currentSharedNoteRows, so that the move tool counts rows as before (the rows left are one block of it).
    const rowHiddenForVoice = (pattern, row) => {
      const activeTrack = activeTrackFor(pattern);
      const soundEffect = activeTrack && trackSoundEffect(activeTrack);
      return !!soundEffect && isVoiceInstrument(soundEffect) && !rowIsAvailable(activeTrack, row);
    };
    const labelRowUnavailable = (pattern, row) => {
      const activeTrack = activeTrackFor(pattern);
      return !!activeTrack && !rowIsAvailable(activeTrack, row);
    };
    const rowAudf = (track, row) => {
      if (row.midi === 'hit') return null;
      const soundEffect = trackSoundEffect(track);
      if (!soundEffect) return null;
      // (A voice has no frequency of the console: the note is silent there, the chip says it.)
      if (isVoiceInstrument(soundEffect)) return 0;
      if (rawFrequencyOf(row.midi) !== null) return rawFrequencyOf(row.midi);
      const tia = trackUsesTia(track);
      return soundHasTunableNotes(soundEffect, tia) ? audfByMidiForAudc(soundEffect.audc, tia).get(row.midi) : null;
    };

    // One "slice" of a step, in LENGTH_UNITS_PER_STEP units, per the "Note
    // duration snap" dropdown - a fresh note is exactly one slice long, and
    // a resize drag snaps to multiples of it.
    const subdivisionUnitLength = () => {
      if (renderCache.live && renderCache.sliceUnits) return renderCache.sliceUnits;
      const units = Math.max(1, Math.round(LENGTH_UNITS_PER_STEP / effectiveSubdivision()));
      if (renderCache.live) renderCache.sliceUnits = units;
      return units;
    };

    // Length (LENGTH_UNITS_PER_STEP units) of the last note placed or
    // resized (see handlePatternCellClick/stopResize) - a newly placed note
    // reuses this instead of always snapping to the current subdivision, so
    // laying down a run of same-length notes (or matching a length you just
    // dragged out) doesn't need re-picking the subdivision each time. Null
    // until the first note is actually placed/resized this session, at
    // which point newNoteLength below falls back to the plain subdivision
    // length exactly like every new note already worked before this.
    const lastNoteLength = ref(null);
    const newNoteLength = () => lastNoteLength.value || subdivisionUnitLength();

    // Volume override (an absolute AUDV, or null for "this instrument's
    // plain default") of the last note placed or resized/volume-edited (see
    // handlePatternCellClick, stopResize, handleVolumeBarMove/
    // handleVolumePercentChange) - tracked for a possible future feature,
    // but NOT applied to prefill a brand new note's volume the way
    // newNoteLength reuses the last length for a new note's length: a
    // freshly placed note (in an empty slot, nothing to preserve) always
    // starts unset instead, so it plays at whatever volume its
    // instrument is set to on the Sound tab (see noteAudv's fallback),
    // never a leftover custom volume from some other, possibly
    // differently-voiced note - confirmed as a real reported bug when this
    // still did carry forward.
    const lastNoteAudv = ref(null);

    // Both a note's step (start) and length are in LENGTH_UNITS_PER_STEP
    // units now (not whole steps) - a note can start at any sub-step slice,
    // not just a step's  beginning (see the subdivision dropdown). These
    // convert that back to whole-step indices, for the step-level
    // containment checks (monophonic blocking, resize boundaries, which
    // rendered cell a note's tip falls in) that the rest of this file's grid
    // logic is built around.
    const noteStartStep = (note) => Math.floor(note.step / LENGTH_UNITS_PER_STEP);
    const noteEndStepExclusive = (note) => Math.ceil((note.step + note.length) / LENGTH_UNITS_PER_STEP);

    // Where (0-1, from this step's  left edge) a note's tip actually
    // sits - not simply how much of the step it covers, which only happens
    // to match the tip's true position when the note starts right at the
    // step's  beginning. A note starting partway into the step (any
    // slice other than the first) needs its real end position measured
    // from the step's edge, not its  width, or the resize handle lands
    // in the wrong spot.
    const noteEndFraction = (note, step) => {
      const stepStartUnits = step * LENGTH_UNITS_PER_STEP;
      const noteEndUnits = note.step + note.length;
      return Math.max(0, Math.min(1, (noteEndUnits - stepStartUnits) / LENGTH_UNITS_PER_STEP));
    };

    // Every ACTIVE TRACK note whose unit range overlaps this step - not
    // just whichever one happens to be first (unlike the old noteAt-based
    // lookup this replaced). A step can hold several short, non-overlapping
    // notes at different slices (see the subdivision dropdown, and
    // notesInCell's  identical reasoning for the main grid above) - each
    // needs its  bar/handle here too, since volume is set per NOTE, not
    // per step.
    // (The volume row asks this twice for each of its steps: the active track's notes are put by the steps they overlap once a render, see
    // renderCache, instead of every step going through all of them.)
    const volumeBarNotesAt = (pattern, step) => {
      let byStep = renderCache.volumeNotes.get(pattern);
      if (!byStep) {
        byStep = new Map();
        const activeTrack = activeTrackFor(pattern);
        (activeTrack ? activeTrack.notes || [] : []).forEach((note) => {
          for (let at = noteStartStep(note); at < noteEndStepExclusive(note); at++) {
            const list = byStep.get(at);
            if (list) list.push(note);
            else byStep.set(at, [note]);
          }
        });
        renderCache.volumeNotes.set(pattern, byStep);
      }
      return byStep.get(step) || NO_NOTES;
    };

    // This step's  left border seam should disappear only where a note
    // actually continues through it from an earlier column - erasing it
    // just because SOME note starts here (while another note's bar sits at
    // the cell's  right edge) would wrongly blend two unrelated notes
    // together.
    const volumeCellIsContinuation = (pattern, step) =>
      volumeBarNotesAt(pattern, step).some((note) => noteStartStep(note) < step);

    // This note's  volume, as a percentage of its INSTRUMENT's  base
    // volume (soundEffect.audv) rather than a raw 0-15 AUDV number - a note
    // with no override of its  reads as a clean 100% (it just plays at
    // the instrument's  volume), and dragging the bar scales down from
    // there, rather than making users think in raw hardware AUDV units.
    // 0% for a silent (audv 0) instrument, since there's no base volume to
    // express a fraction of. Clamped to 100 - a note can no longer be set
    // louder than the instrument's base volume at all (see
    // handleVolumePercentChange's matching clamp), but legacy data from
    // before that cap existed could still store an audv above base, so this
    // keeps the displayed number capped too, not just the bar's height.
    const notePercentOf = (note, soundEffect) => {
      const base = Number(soundEffect.audv) || 0;
      if (base <= 0) return 0;
      return Math.min(100, Math.round((noteAudv(note, soundEffect) / base) * 100));
    };

    const noteVolumePercent = (note, pattern) => {
      const activeTrack = activeTrackFor(pattern);
      const soundEffect = activeTrack && trackSoundEffect(activeTrack);
      return soundEffect ? notePercentOf(note, soundEffect) : 0;
    };

    // How much of THIS step's  column a note actually occupies, as a
    // left offset + width (0-100%) - same startPercent/endPercent math as
    // segmentGradient uses for the main grid's  note coloring, just
    // returned as box-position styles instead of a gradient string. A note
    // starting or ending mid-step (see the "Note duration snap" slices)
    // only fills its  fraction of that step's column, not the whole
    // thing - and since .piano-roll-volume-handle is positioned relative
    // to its  parent bar (left: 0; right: 0 there), giving the bar
    // itself this narrower box automatically narrows the handle to match,
    // with no separate handle-sizing logic needed. Also what lets several
    // notes sharing one step (see volumeBarNotesAt) render side by side
    // instead of overlapping - each one's  slice range gets its
    // slice of the column's width.
    const noteStepSpan = (note, step) => {
      const stepStartUnits = step * LENGTH_UNITS_PER_STEP;
      const startPercent = Math.max(0, ((note.step - stepStartUnits) / LENGTH_UNITS_PER_STEP) * 100);
      const endPercent = Math.min(100, ((note.step + note.length - stepStartUnits) / LENGTH_UNITS_PER_STEP) * 100);
      return {startPercent, widthPercent: endPercent - startPercent};
    };
    const noteStepSpanStyle = (note, step) => {
      const {startPercent, widthPercent} = noteStepSpan(note, step);
      return {left: `${startPercent}%`, width: `${widthPercent}%`};
    };
    // Whether a note's volume number fits in its bar on the step it starts on (the number is drawn there, as wide as that bar). Short notes,
    // two or more in a step, had their numbers run into each other; zoomed in they show again.
    const VOLUME_DIGIT_PX = 6.5;
    const VOLUME_NUMBER_PADDING_PX = 3;
    const volumeNumberFits = (note, pattern) => {
      const barPx = (noteStepSpan(note, noteStartStep(note)).widthPercent / 100) * cellWidthPx();
      return barPx >= String(noteVolumePercent(note, pattern)).length * VOLUME_DIGIT_PX + VOLUME_NUMBER_PADDING_PX;
    };

    // Bar height is this note's  volume as a percentage of the
    // instrument's  base volume (see notePercentOf), clamped to 100% -
    // dragging can't push a note louder than its  instrument's base
    // (see handleVolumeBarPointerDown/handleVolumeBarMove), but existing
    // data from before that cap existed could still be stored above it,
    // so the bar's  height stays visually capped even if the raw
    // percentage shown in the value label doesn't need to be. Same
    // instrument colour the note itself already shows in the grid above
    // (instrumentColor), so the bar reads as clearly belonging to the
    // same note/instrument. Rendered (via volumeBarNotesAt in the
    // template) across every step the note covers, not just its  first
    // one, so the bar reads as one continuous shape spanning the note's
    // full length, same as the note itself does in the grid above.
    const volumeBarStyleFor = (note, pattern, step) => {
      const activeTrack = activeTrackFor(pattern);
      return {
        height: `${Math.max(0, Math.min(100, noteVolumePercent(note, pattern)))}%`,
        backgroundColor: activeTrack ? instrumentColor(activeTrack) : undefined,
        ...noteStepSpanStyle(note, step),
      };
    };

    // Every OTHER track's  note(s) overlapping this step (if any) -
    // shown as faint, non-interactive bars behind the active track's,
    // so a channel/instrument switch doesn't make the rest of the
    // pattern's volume shape disappear from this row entirely. Mirrors
    // .piano-roll-cell-foreign's "still visible, just dimmed and
    // inert" treatment for a foreign note in the grid above, and (like
    // volumeBarNotesAt) can return more than one note for the same step.
    // Built for every step at once, once per render (each step went through
    // every note of every track).
    const otherTrackVolumeBars = (pattern, step) => {
      let byStep = renderCache.otherVolumeBars.get(pattern);
      if (!byStep) {
        byStep = new Map();
        const activeTrack = activeTrackFor(pattern);
        (pattern.tracks || []).forEach((track) => {
          if (track === activeTrack) return;
          const soundEffect = trackSoundEffect(track);
          if (!soundEffect) return;
          (track.notes || []).forEach((note) => {
            const height = `${Math.max(0, Math.min(100, notePercentOf(note, soundEffect)))}%`;
            for (let at = noteStartStep(note); at < noteEndStepExclusive(note); at++) {
              const bar = {
                key: `${track.id}:${note.step}`,
                style: {height, backgroundColor: instrumentColor(track), ...noteStepSpanStyle(note, at)},
              };
              const list = byStep.get(at);
              if (list) list.push(bar); else byStep.set(at, [bar]);
            }
          });
        });
        renderCache.otherVolumeBars.set(pattern, byStep);
      }
      return byStep.get(step) || NO_NOTES;
    };

    // A track is monophonic (one real hardware channel), so at most one note
    // can occupy any given UNIT of time - but several short, sequential
    // (non-overlapping) notes can still share one step, each at its
    // slice (see the subdivision dropdown). Whole-step versions of these
    // (below) are for the grid's  per-step rendering/grey-out; the click
    // handler itself checks the exact clicked unit range instead, so
    // placing a note in one free slice never gets blocked by an unrelated
    // note elsewhere in the same step.
    // (In a render the notes are indexed by step once: the title of every empty cell asked this of every note.)
    const noteAt = (track, step) => {
      const notes = (track && track.notes) || [];
      if (!track || !renderCache.live) return notes.find((note) => step >= noteStartStep(note) && step < noteEndStepExclusive(note)) || null;
      const byStep = renderMemo(renderCache.notesByStep, track, () => {
        const index = new Map();
        notes.forEach((note) => {
          for (let at = noteStartStep(note); at < noteEndStepExclusive(note); at++) if (!index.has(at)) index.set(at, note);
        });
        return index;
      });
      return byStep.get(step) || null;
    };

    // TIA has 2 real hardware channels - two tracks on DIFFERENT channels can
    // genuinely sound at once, so only a track sharing the active track's
    // channel can block a new note here; a different-channel track's note at
    // the same step is no obstacle.
    const channelBlockingNote = (pattern, activeTrack, step) =>
      pattern.tracks.find((track) =>
        track !== activeTrack && track.channel === activeTrack.channel && noteAt(track, step)) || null;

    // The EXACT unit ranges within this step where a different track sharing
    // the active track's channel already has a note - a channel can only
    // play one pitch at a time, but only the precise overlapping range is
    // actually blocked (see canPlaceNoteAt, which checks at this same
    // granularity for the click itself), and it applies the same way to
    // every row in this step (blocking is about channel + time, never
    // pitch) - other slices, and other rows' cells outside these ranges,
    // stay fully available.
    const blockedRangesInStep = (pattern, activeTrack, step) => {
      if (!activeTrack) return [];
      // The same for every row of a step, so computed once per step per
      // render rather than once per cell.
      const cacheKey = `${pattern.id}:${activeTrack.id}:${step}`;
      const cached = renderCache.blockedRanges.get(cacheKey);
      if (cached) return cached;
      const stepStartUnits = step * LENGTH_UNITS_PER_STEP;
      const stepEndUnits = stepStartUnits + LENGTH_UNITS_PER_STEP;
      const ranges = [];
      pattern.tracks.forEach((track) => {
        if (track === activeTrack || track.channel !== activeTrack.channel) return;
        (track.notes || []).forEach((note) => {
          const start = Math.max(stepStartUnits, note.step);
          const end = Math.min(stepEndUnits, note.step + note.length);
          if (end > start) ranges.push({start, end});
        });
      });
      renderCache.blockedRanges.set(cacheKey, ranges);
      return ranges;
    };

    // A single step's cell can now show more than one note (several short
    // ones on the same row, at different slices) - returns every {note,
    // track} touching (row.midi, step), active track's  notes first, so
    // they're never hidden behind an overlapping different-channel track's
    // note when both are drawn.
    //
    // Every cell of the piano roll asks this several times per render (its
    // style, classes and title), and a pattern can have thousands of cells, so
    // answering each by scanning every note of every track made one render
    // take hundreds of milliseconds and allocate hundreds of megabytes - and
    // playback re-renders the roll many times a second to move the playhead,
    // which froze and then crashed the browser tab. The notes are indexed by
    // (row, step) once per render instead (the index is dropped before each
    // re-render, so it is rebuilt from the current notes every time, inside
    // that render, where Vue tracks what it reads).
    const cellNotesIndex = (pattern) => {
      let index = renderCache.cellNotes.get(pattern);
      if (index) return index;
      index = new Map();
      const addTrack = (track) => {
        (track.notes || []).forEach((note) => {
          const lastStep = noteEndStepExclusive(note);
          for (let step = noteStartStep(note); step < lastStep; step++) {
            const key = `${note.midi}:${step}`;
            const found = index.get(key);
            if (found) found.push({note, track});
            else index.set(key, [{note, track}]);
          }
        });
      };
      const activeTrack = activeTrackFor(pattern);
      if (activeTrack && !isTrackHidden(pattern, activeTrack)) addTrack(activeTrack);
      pattern.tracks.forEach((track) => {
        if (track !== activeTrack && !isTrackHidden(pattern, track)) addTrack(track);
      });
      renderCache.cellNotes.set(pattern, index);
      return index;
    };
    const NO_NOTES = Object.freeze([]);
    const notesInCell = (pattern, row, step) => cellNotesIndex(pattern).get(`${row.midi}:${step}`) || NO_NOTES;

    // The single note this cell would report for simple (title/tip/resize)
    // purposes - the active track's  note here if it has one, otherwise
    // whichever other note is drawn. Cells with several notes (see
    // notesInCell) only ever get a resize handle for the active track's
    // one anyway.
    const findDisplayedNote = (pattern, row, step) => notesInCell(pattern, row, step)[0] || null;

    const patternCellClasses = (pattern, row, step, stepCount) => {
      if (step >= stepCount) return {'piano-roll-cell-length-disabled': true};
      const displayed = findDisplayedNote(pattern, row, step);
      const activeTrack = activeTrackFor(pattern);
      // A note belonging to a DIFFERENT CHANNEL isn't a real conflict for
      // the active track - the TIA's two channels play independently, so
      // that note being here doesn't stop the active track from placing
      // its. Most visible on the shared "Hit" row, since every
      // untunable instrument on EITHER channel shares that one row, so two
      // different channels both wanting a Hit note at the same step is
      // common - without this, the second channel's  Hit row looked
      // dimmed/blocked (piano-roll-cell-foreign below) even though
      // clicking it would have worked fine. Falls through to the same
      // empty-cell classing as if this note weren't here at all; its
      // color still paints via patternCellStyle regardless (that's a
      // separate, unrelated layer).
      if (displayed && activeTrack && displayed.track !== activeTrack && displayed.track.channel !== activeTrack.channel) {
        if (!rowIsAvailable(activeTrack, row)) return {'piano-roll-cell-disabled': true};
        return {};
      }
      if (displayed) {
        return {
          'piano-roll-cell-active': true,
          'piano-roll-cell-continuation': step !== noteStartStep(displayed.note),
          'piano-roll-cell-foreign': displayed.track !== activeTrack,
          // This row can be one the ACTIVE track can't use at all - either
          // because the note shown here belongs to a different instrument
          // (e.g. a tuned-note row while a noise instrument is selected), OR
          // because it's the active track's  note but its instrument's
          // Sound type changed to something untunable AFTER the note was
          // placed (notes are never deleted or rewritten when that
          // happens - see flattenSongEvents'  note on this - so a
          // once-valid note can be sitting on a row that's no longer valid
          // for its  instrument). Either way, without this it looked
          // like a perfectly normal, currently-valid note.
          'piano-roll-cell-row-unavailable': !!activeTrack && !rowIsAvailable(activeTrack, row),
        };
      }
      if (!activeTrack) return {};
      // Channel-conflict blocking is now painted precisely (only the exact
      // blocked unit ranges - see blockedRangesInStep/patternCellStyle)
      // instead of darkening the whole cell, since a step can be partly
      // free even when another same-channel track occupies some of it.
      if (!rowIsAvailable(activeTrack, row)) return {'piano-roll-cell-disabled': true};
      return {};
    };

    // Light vertical divider(s) marking the "Note duration snap" slices
    // within a step - lighter than the step boundary lines (.piano-roll-cell
    // itself already draws those via its  border-left) so a step's
    // edge always reads as more prominent than a slice within it. null (no
    // extra lines) when the dropdown is 1 - one slice IS the whole step.
    // (Worked out once for every drawing of the piano roll, by refreshSliceGrid, which the template calls on the element that holds
    // it all: reading the snap for each of thousands of cells took a good part of a second when the tab opened.)
    let sliceGridCache = null;
    let headerSliceGridCache = null;
    const refreshSliceGrid = () => {
      const subdivision = effectiveSubdivision();
      const slicePercent = 100 / subdivision;
      // Light lines on the dark cells of Dark Mode (dark ones on its light cells vanish).
      const sliceLine = darkModeStorage.value ? 'rgba(255, 255, 255, 0.09)' : 'rgba(0, 0, 0, 0.08)';
      const headerLine = darkModeStorage.value ? 'rgba(255, 255, 255, 0.07)' : 'rgba(0, 0, 0, 0.05)';
      sliceGridCache = subdivision <= 1 ? null : `repeating-linear-gradient(to right, ${sliceLine} 0, ${sliceLine} 1px, ` +
        `transparent 1px, transparent ${slicePercent}%)`;
      headerSliceGridCache = subdivision <= 1 ? null : `repeating-linear-gradient(to right, ${headerLine} 0, ${headerLine} 1px, ` +
        `transparent 1px, transparent ${slicePercent}%)`;
      return subdivision;
    };
    const sliceGridImage = () => sliceGridCache;

    // Same slice divisions as sliceGridImage, echoed onto the step ruler
    // (.piano-roll-step-number) above the piano roll itself - fainter than
    // both that function's  slice lines (0.08) and .piano-roll-cell's
    // step-edge border (0.22), so the ruler stays a quiet reference rather
    // than competing with the piano roll's, more prominent grid.
    const headerSliceGridImage = () => headerSliceGridCache;

    // A note shorter than a full step (or a multi-step note's  tail) only
    // fills part of the cell; a step can also hold several short, sequential
    // notes at once (see notesInCell) - all rendered as colored bands within
    // a single gradient image layered over the slice grid (rather than
    // separate overlay elements), so the rest of the cell (border, hover,
    // etc.) stays untouched.
    // Each kind of thing a cell can show is its  gradient layer (not
    // stops concatenated into one gradient) - keeps the hover preview's
    // 4 stops independent of however many note segments are also in this
    // cell, so there's no risk of out-of-order stop positions between them.
    // Layers are listed topmost-first: the hover preview always paints over
    // real notes, so it's visible even hovering a slice/step that already
    // has something placed there.
    // Fades a note's  color toward the cell background when its
    // instrument is muted, so muted notes stay visible (still show where
    // they are) without competing with unmuted ones for attention.
    // mixColorWithTransparent works uniformly whether the source color is
    // hsl(...) (an auto-assigned instrument color - see autoInstrumentColor)
    // or the rgb(...)/hex a user picked explicitly on the Sound tab, unlike
    // trying to parse/rewrite the color string's  alpha channel
    // per-format.
    const mutedNoteColor = (color) => mixColorWithTransparent(color, 35);

    const segmentGradient = (stepStartUnits, startUnits, endUnits, color) => {
      const startPercent = Math.max(0, ((startUnits - stepStartUnits) / LENGTH_UNITS_PER_STEP) * 100);
      const endPercent = Math.min(100, ((endUnits - stepStartUnits) / LENGTH_UNITS_PER_STEP) * 100);
      return `linear-gradient(to right, transparent ${startPercent}%, ${color} ${startPercent}%, ` +
        `${color} ${endPercent}%, transparent ${endPercent}%)`;
    };

    // A distinct color per hover outcome, so the exact effect a click would
    // have is legible before it happens, not just "something will change
    // here": blue for placing a genuinely new note on an empty slot, purple
    // for touching something already there (this instrument's  note,
    // either replaced at a different pitch - see the 'overwrite' mode below
    // - or removed outright at the same pitch), red for a slot this click
    // can't use at all (see canPlaceNoteAt - wrong row for this instrument,
    // or a different track already holding the channel here). Blended (via
    // normal alpha stacking) over an existing note's  color for
    // overwrite/remove, or over the empty cell for add/blocked, so each
    // still reads clearly despite sharing a color with its sibling mode.
    const HOVER_PREVIEW_COLORS = {
      add: 'rgba(25, 118, 210, 0.4)',
      overwrite: 'rgba(156, 39, 176, 0.4)',
      remove: 'rgba(156, 39, 176, 0.4)',
      blocked: 'rgba(200, 30, 30, 0.35)',
    };
    // A slice of a step another track on the same channel is already using
    // (see blockedRangesInStep). A lighter tone than
    // .piano-roll-cell-disabled/.piano-roll-cell-length-disabled (a whole row
    // this instrument can't play, 0.18): it is only one slice, often every
    // other step, and at the full tone those bands read as heavy vertical
    // stripes through the grid.
    const BLOCKED_RANGE_COLOR = 'rgba(0, 0, 0, 0.08)';
    // Translucent rather than solid, so a note/other layer underneath the
    // currently-playing slice still shows through it. Vuetify's  default
    // theme "primary" blue (#1976D2 - see plugins/vuetify.js, no custom
    // theme colors are set), matching the loop button's active tint and the
    // zoom slider.
    const PLAYHEAD_COLOR = 'rgba(25, 118, 210, 0.55)';
    // Same blue, fainter - where Play will pick up from next (see
    // patternSeekUnits) while this pattern's actually stopped, not where
    // it's genuinely playing right now. Lighter so a still, "armed" marker
    // never reads as "audio is happening here this instant" the way the
    // live playhead does.
    const ARMED_PLAYHEAD_COLOR = 'rgba(25, 118, 210, 0.28)';
    // Fainter still - a hover preview of where clicking the ruler right now
    // would arm/seek to (see seekHover), shown on the ruler itself so it
    // never gets mistaken for either playhead color above.
    const SEEK_HOVER_COLOR = 'rgba(25, 118, 210, 0.15)';
    // The Select tool's marquee result (see pianoRollSelection) -
    // painted as a segmentGradient layer over the EXACT note range, same as
    // every other per-note layer below, rather than a plain CSS class
    // covering the whole cell (an earlier version of this did that) -
    // confirmed as a real reported bug otherwise ("only notes should be
    // selected, not the steps they're in... accurately show selection based
    // on music note length, not step length") for any note shorter than a
    // full step, or not starting exactly on a step boundary.
    const SELECTION_COLOR = 'rgba(144, 202, 249, 0.9)';

    // Shared by patternCellStyle (the piano roll itself) and rulerCellStyle
    // (the step-number row above it) so both always agree on exactly which
    // slice a given elapsedUnits falls into, and don't drift out of sync
    // with each other. Snapped to the same "Note duration snap" slice width
    // notes themselves snap to (see subdivisionUnitLength), like a DAW step
    // sequencer's  playhead - a continuous, unsnapped position would
    // drift smoothly across a step instead of visibly landing on each of its
    // slices in turn as the song plays. Null (no layer) when elapsedUnits'
    // slice doesn't fall within this particular step at all.
    const playheadSliceLayer = (elapsedUnits, stepStartUnits, color) => {
      const slice = subdivisionUnitLength();
      const sliceStart = Math.floor(elapsedUnits / slice) * slice;
      const sliceEnd = sliceStart + slice;
      if (sliceEnd <= stepStartUnits || sliceStart >= stepStartUnits + LENGTH_UNITS_PER_STEP) return null;
      return segmentGradient(stepStartUnits, sliceStart, sliceEnd, color);
    };

    // The step-number ruler's  background - the same playhead (live or
    // armed - see patternDisplayedHead) and hover preview (see seekHover)
    // the piano roll itself shows, plus the ruler's  always-on slice
    // grid (see headerSliceGridImage), so the ruler reads as the same
    // "column" as whatever it lines up with below it.
    const rulerCellStyle = (pattern, step) => {
      const stepStartUnits = step * LENGTH_UNITS_PER_STEP;
      const layers = [];
      const hover = seekHover.value;
      if (hover && hover.patternId === pattern.id) {
        const layer = playheadSliceLayer(hover.units, stepStartUnits, SEEK_HOVER_COLOR);
        if (layer) layers.push(layer);
      }
      const head = patternDisplayedHead(pattern);
      if (head) {
        const layer = playheadSliceLayer(
            head.elapsedUnits, stepStartUnits, head.live ? PLAYHEAD_COLOR : ARMED_PLAYHEAD_COLOR);
        if (layer) layers.push(layer);
      }
      const grid = headerSliceGridImage();
      if (grid) layers.push(grid);
      return layers.length ? {backgroundImage: layers.join(', ')} : {};
    };

    const fillerStyle = (pattern) => {
      const width = cellWidthPx();
      return {'flex': `0 0 ${(MAX_PATTERN_STEPS - stepsFor(pattern)) * width}px`, '--step-width': `${width}px`};
    };

    const patternCellStyle = (song, pattern, row, step) => {
      const grid = sliceGridImage();
      const notes = notesInCell(pattern, row, step);
      const activeTrack = activeTrackFor(pattern);
      const stepStartUnits = step * LENGTH_UNITS_PER_STEP;

      const layers = [];
      const head = patternDisplayedHead(pattern);
      if (head) {
        const layer = playheadSliceLayer(
            head.elapsedUnits, stepStartUnits, head.live ? PLAYHEAD_COLOR : ARMED_PLAYHEAD_COLOR);
        if (layer) layers.push(layer);
      }
      if (notes.length) {
        notes
            .slice()
            .sort((a, b) => a.note.step - b.note.step)
            .forEach(({note, track}) => {
              // The selection tint has to be pushed BEFORE the note's base
              // color below, not after - CSS stacks multiple background-
              // image layers with the FIRST one on top, so pushing it last
              // (as before) buried it under the note's opaque color and it
              // never actually showed, despite isNoteSelected being true.
              if (isNoteSelected(note)) {
                layers.push(segmentGradient(stepStartUnits, note.step, note.step + note.length, SELECTION_COLOR));
              }
              const color = isTrackMuted(song, pattern, track) ?
                mutedNoteColor(instrumentColor(track)) : instrumentColor(track);
              layers.push(segmentGradient(stepStartUnits, note.step, note.step + note.length, color));
            });
      }
      // Only the exact ranges another same-channel track already occupies -
      // see blockedRangesInStep - not the whole cell, so a step that's only
      // partly busy still reads as partly available. Skipped on a row this
      // instrument can't use at all (piano-roll-cell-disabled already
      // covers that uniformly) to avoid uneven double-darkening there.
      if (activeTrack && rowIsAvailable(activeTrack, row)) {
        blockedRangesInStep(pattern, activeTrack, step).forEach(({start, end}) =>
          layers.push(segmentGradient(stepStartUnits, start, end, BLOCKED_RANGE_COLOR)));
      }
      if (grid) layers.push(grid);

      return layers.length ? {backgroundImage: layers.join(', ')} : {};
    };

    const patternCellTitle = (pattern, row, step, stepCount) => {
      if (step >= stepCount) return 'Increase the pattern\'s Length to use this step';
      const displayed = findDisplayedNote(pattern, row, step);
      const activeTrack = activeTrackFor(pattern);
      // Same "different channel isn't a real conflict" reasoning as
      // patternCellClasses above - don't describe this cell as belonging
      // to that other note, since the active track can still place its
      // here.
      if (displayed && activeTrack && displayed.track !== activeTrack && displayed.track.channel !== activeTrack.channel) {
        if (!rowIsAvailable(activeTrack, row)) return `${row.label} - not in tune for this instrument`;
        return row.label;
      }
      if (displayed) {
        if (displayed.track === activeTrack) return row.label;
        const soundEffect = trackSoundEffect(displayed.track);
        return `${row.label} - ${soundEffect ? (soundEffect.name || 'unnamed instrument') : 'another instrument'}`;
      }
      if (!activeTrack) return row.label;
      if (noteAt(activeTrack, step)) return 'The selected instrument already has a note at this step';
      const channelConflict = channelBlockingNote(pattern, activeTrack, step);
      if (channelConflict) {
        const conflictSound = trackSoundEffect(channelConflict);
        return `Channel ${activeTrack.channel} is already playing ` +
          `${conflictSound ? (conflictSound.name || 'another instrument') : 'another instrument'} at this step`;
      }
      if (!rowIsAvailable(activeTrack, row)) return `${row.label} - not in tune for this instrument`;
      return row.label;
    };

    // The notes of the selected instrument by cell, once per render (like cellNotesIndex): "text" by the cell a note with
    // words starts in, "tips" by the cell of its last step. Every cell asked both by going through all the notes of the
    // track, which was most of the time of a render of a long pattern.
    const activeNotesIndex = (pattern) => {
      let index = renderCache.activeNotes.get(pattern);
      if (index) return index;
      index = {text: new Map(), tips: new Map()};
      const add = (map, key, note) => {
        const list = map.get(key);
        if (list) list.push(note); else map.set(key, [note]);
      };
      const activeTrack = activeTrackFor(pattern);
      if (activeTrack && !isTrackHidden(pattern, activeTrack)) {
        (activeTrack.notes || []).forEach((note) => {
          if (plainNoteText(note.text)) add(index.text, `${note.midi}:${Math.floor(note.step / LENGTH_UNITS_PER_STEP)}`, note);
          add(index.tips, `${note.midi}:${noteEndStepExclusive(note) - 1}`, note);
        });
      }
      renderCache.activeNotes.set(pattern, index);
      return index;
    };
    // The notes of the selected instrument that start in this cell and have words: the words are drawn there.
    const activeTrackTextNotes = (pattern, row, step) => activeNotesIndex(pattern).text.get(`${row.midi}:${step}`) || NO_NOTES;
    // The text of a note as it is drawn on it: without the commands of the chip (written between < and >).
    const plainNoteText = (text) => String(text || '').replace(/<[^<>]*>/g, ' ').replace(/\s+/g, ' ').trim();

    // The words of a note of a voice (see utils/note-speech.js): the voice of the instrument of the track and the text strings of the project.
    const textStringsStorage = useTextStringsStorage();
    const noteVoice = (soundEffect) => {
      const strings = processTextStringsStorageDefaults(textStringsStorage);
      return {strings, voice: strings.voices.find((candidate) => Number(candidate.id) === Number(soundEffect.avoxVoice)) || strings.voices[0]};
    };
    const noteBytesOf = (note, soundEffect) => {
      const {strings, voice} = noteVoice(soundEffect);
      return noteSpeechBytes(note, voice, strings);
    };
    // Says a note at once (its words, at its pitch). A note with no words says "la", so that a click on it lets the voice at that pitch be heard.
    // With the tempo (the pattern's) it stops when the note ends, as it does in the ROM.
    let sayNoteTimer = null;
    const sayNote = (note, soundEffect, tempo = 0) => {
      const bytes = noteBytesOf(note.text && String(note.text).trim() ? note : {...note, text: 'la'}, soundEffect);
      window.clearTimeout(sayNoteTimer);
      if (!bytes.length) return;
      speakBytes(bytes);
      if (tempo > 0 && note.length > 0) sayNoteTimer = window.setTimeout(stopSpeech, (30 / tempo) / LENGTH_UNITS_PER_STEP * note.length * 1000);
    };
    // The sound of every note with words is made ahead, so that the preview plays it in time.
    const warmVoiceNotes = () => {
      const voices = new Map(soundEffects().filter(isVoiceInstrument).map((soundEffect) => [`${soundEffect.id}`, soundEffect]));
      if (!voices.size) return;
      state.value.songs.forEach((song) => (song.patterns || []).forEach((pattern) => (pattern.tracks || []).forEach((track) => {
        const soundEffect = voices.get(`${track.soundEffectId}`);
        if (soundEffect) (track.notes || []).forEach((note) => note.text && warmSpeech(noteBytesOf(note, soundEffect)));
      })));
    };

    // Double-click on a note of a voice instrument: the editor of its words.
    const noteTextOpen = ref(false);
    const noteTextDraft = ref('');
    const noteTextTarget = ref(null);
    const noteTextInfo = ref({words: '', pitch: '', time: ''});
    const refreshNoteTextInfo = async () => {
      const target = noteTextTarget.value;
      if (!target) return;
      const {strings} = noteVoice(target.soundEffect);
      const words = noteSpeechWords({text: noteTextDraft.value}, strings);
      const pitch = `Pitch ${target.label}, PITCH ${notePitchControl(target.note.midi)} of the chip.`;
      noteTextInfo.value = {words, pitch, time: ''};
      const bytes = noteBytesOf({text: noteTextDraft.value, midi: target.note.midi}, target.soundEffect);
      if (!bytes.length) return;
      const seconds = await speechSeconds(bytes);
      if (noteTextTarget.value === target && seconds) noteTextInfo.value = {words, pitch, time: `It takes about ${seconds.toFixed(1)} seconds to say.`};
    };
    watch(noteTextDraft, refreshNoteTextInfo);
    const handleCellDoubleClick = (song, pattern, row, step, stepCount, event) => {
      if (step >= stepCount) return;
      const activeTrack = activeTrackFor(pattern);
      if (!activeTrack) return;
      const soundEffect = trackSoundEffect(activeTrack);
      if (!isVoiceInstrument(soundEffect)) return;
      const startUnits = step * LENGTH_UNITS_PER_STEP + clickedSliceOffsetUnits(event);
      const note = (activeTrack.notes || []).find((candidate) => startUnits >= candidate.step && startUnits < candidate.step + candidate.length);
      if (!note) return;
      const label = (currentSharedNoteRows().find((candidate) => candidate.midi === note.midi) || {}).label || `${note.midi}`;
      noteTextTarget.value = {note, soundEffect, label};
      noteTextDraft.value = note.text || '';
      noteTextOpen.value = true;
      refreshNoteTextInfo();
    };
    // The buttons that put a command of the chip in the text at the cursor, written between < and >.
    const noteTextField = ref(null);
    const speechCommands = SPEECH_COMMANDS;
    const handleInsertNoteCommand = (command) => {
      const input = noteTextField.value && noteTextField.value.$refs ? noteTextField.value.$refs.input : null;
      const text = noteTextDraft.value;
      const start = input && input.selectionStart !== null && input.selectionStart !== undefined ? input.selectionStart : text.length;
      const end = input && input.selectionEnd !== null && input.selectionEnd !== undefined ? input.selectionEnd : text.length;
      const before = text.slice(0, start);
      const after = text.slice(end);
      const insert = `<${command}>`;
      noteTextDraft.value = `${before}${before && !/\s$/.test(before) ? ' ' : ''}${insert}${after && !/^\s/.test(after) ? ' ' : ''}${after}`;
      const position = before.length + (before && !/\s$/.test(before) ? 1 : 0) + insert.length;
      nextTick(() => {
        if (!input) return;
        input.focus();
        input.setSelectionRange(position, position);
      });
    };
    // The channels a track can be on. A voice is spoken by the AtariVox, one phrase at a time, so it has one entry, "AtariVox"; the channel of the music that
    // keeps the time of its notes (they are silent for the console) is chosen for it (see handleInstrumentChange).
    const isVoiceTrack = (track) => isVoiceInstrument(trackSoundEffect(track));
    // (Any (lane): the row plays on the channel of the playlist lane its pattern's clip is on, see the playlist above.)
    const shownTrackChannel = (track) => (track.channel === LANE_CHANNEL || isVoiceTrack(track) ? track.channel : shownLane(track.channel));
    const channelItemsFor = (track) => (isVoiceTrack(track) ? [{text: 'AtariVox', value: Number(track.channel)}] :
      [{text: 'Any (lane)', value: LANE_CHANNEL}, ...channelOptions().map(([text, value]) => ({text, value: Number(value)}))]);
    // The channel for a voice: the one the voice already has in the song (all its notes are on one), else the one with the fewest notes of other instruments
    // in the pattern.
    const pickVoiceChannel = (song, pattern, track) => {
      const id = `${track.soundEffectId}`;
      for (const other of (song.patterns || [])) {
        const used = (other.tracks || []).find((candidate) => candidate !== track && `${candidate.soundEffectId}` === id && (candidate.notes || []).length);
        if (used) return Number(used.channel);
      }
      const channels = channelOptions().map(([, value]) => Number(value));
      const count = (channel) => (pattern.tracks || []).filter((candidate) => candidate !== track && Number(candidate.channel) === channel)
          .reduce((total, candidate) => total + (candidate.notes || []).length, 0);
      return channels.reduce((best, channel) => (count(channel) < count(best) ? channel : best), channels[0]);
    };
    const handleInstrumentChange = (song, pattern, track) => {
      if (isVoiceTrack(track)) track.channel = pickVoiceChannel(song, pattern, track);
      handleChildChange();
    };
    const handleSaveNoteText = () => {
      const target = noteTextTarget.value;
      if (target) {
        const text = noteTextDraft.value.trim();
        Vue.set(target.note, 'text', text);
        if (!text) Vue.delete(target.note, 'text');
        warmVoiceNotes();
        handleChildChange();
      }
      noteTextOpen.value = false;
    };
    const handleSayNoteText = () => {
      const target = noteTextTarget.value;
      if (target) sayNote({text: noteTextDraft.value, midi: target.note.midi}, target.soundEffect);
    };

    // Every ACTIVE TRACK note whose last occupied step is this one - a
    // step can hold several short notes at different slices (see
    // notesInCell), and each needs its resize handle. This used to go
    // through findDisplayedNote, which only ever returns the FIRST note in
    // the cell - so only whichever note happened to be first (in practice,
    // the earliest slice) ever got a handle at all; any other note sharing
    // the same step was impossible to resize.
    const activeTrackNoteTips = (pattern, row, step) => activeNotesIndex(pattern).tips.get(`${row.midi}:${step}`) || NO_NOTES;

    // Where within a step (in LENGTH_UNITS_PER_STEP units, from that step's
    // start) a click landed, snapped to the current "Note duration snap"
    // slices - so clicking partway across a step starts a new note at that
    // slice, not always at the step's  beginning. Falls back to the
    // step's start if there's no usable click-position info (offsetX only
    // means something when the click's  target was the cell itself,
    // which holds whenever this is reached from a real click event on an
    // empty cell - see the template).
    const clickedSliceOffsetUnits = (event) => {
      const subdivision = effectiveSubdivision();
      const offsetX = event && typeof event.offsetX === 'number' ? event.offsetX : 0;
      const sliceIndex = Math.max(0, Math.min(subdivision - 1, Math.floor((offsetX / cellWidthPx()) * subdivision)));
      return sliceIndex * (LENGTH_UNITS_PER_STEP / subdivision);
    };

    // Shared by the real click handler and the hover preview below, so the
    // preview always shows exactly what a click would actually do. The
    // active track's overlapping note (if any) isn't a blocker here -
    // placing a new note where this instrument already has one just
    // replaces it (see handlePatternCellClick) - only a DIFFERENT track
    // sharing the channel is a real hardware conflict.
    //
    // Any instrument (tunable or noise) is allowed to overlap whatever
    // another track sharing its channel is already playing - real hardware
    // has only one waveform generator per channel, so this doesn't truly mix
    // two sounds, it briefly "steals" the channel for the new note's
    // duration, then hands the interrupted note back for whatever's left of
    // its  length (see flattenPatternEvents in generators/bbasic/
    // music.js, which splits the interrupted note around it and resumes it
    // afterward - the same "briefly steal the channel, no dev var, no
    // runtime resume check" technique a real tracker's auto hi-hat uses).
    // Which note actually wins the overlap is decided by Priority (see the
    // Sound tab's  field, and flattenPatternEvents' matching resolution
    // pass), not by which one is being placed here.
    const canPlaceNoteAt = (pattern, activeTrack, row, startUnits, endUnits) =>
      rowIsAvailable(activeTrack, row);

    // A faint preview of exactly where/how long a note would land if clicked
    // right now - without this, hovering could only show the whole cell
    // highlighted (CSS :hover can't know the mouse's X position within it),
    // which reads as "this will fill the whole step" even when the current
    // slice snap would only fill a fraction of it.
    // It is drawn straight on one box over the piano roll (not through Vue): the page draws the thousands of cells again for any state
    // it reads, so a preview in the state made each move of the mouse wait for that, and the highlight came late.
    let hoverOverlay = null;
    const hideHoverPreview = () => {
      if (hoverOverlay) hoverOverlay.style.display = 'none';
    };
    const showHoverPreview = (cell, pattern, row, preview) => {
      const roll = cell.closest('.piano-roll');
      const overlay = roll && roll.querySelector('.piano-roll-hover-preview');
      if (!overlay) return;
      if (hoverOverlay && hoverOverlay !== overlay) hoverOverlay.style.display = 'none';
      hoverOverlay = overlay;
      // (The place among the rows shown: the rows not drawn are padding of the same height, see rollPaddingStyle.)
      const rowIndex = preview ? shownNoteRows(pattern).findIndex((candidate) => candidate.midi === row.midi) : -1;
      if (!preview || rowIndex < 0) {
        overlay.style.display = 'none';
        return;
      }
      const unitWidth = cellWidthPx() / LENGTH_UNITS_PER_STEP;
      overlay.style.left = `${PIANO_ROLL_LABEL_WIDTH + preview.startUnits * unitWidth}px`;
      overlay.style.top = `${rowIndex * PIANO_ROLL_ROW_HEIGHT_PX}px`;
      overlay.style.width = `${Math.max(1, (preview.endUnits - preview.startUnits) * unitWidth)}px`;
      overlay.style.height = `${PIANO_ROLL_ROW_HEIGHT_PX - 1}px`;
      overlay.style.backgroundColor = HOVER_PREVIEW_COLORS[preview.mode];
      overlay.style.display = 'block';
    };
    const handleCellHover = (pattern, row, step, stepCount, event) => {
      const activeTrack = activeTrackFor(pattern);
      if (!activeTrack || step >= stepCount) {
        showHoverPreview(event.currentTarget, pattern, row, null);
        return;
      }
      const startUnits = step * LENGTH_UNITS_PER_STEP + clickedSliceOffsetUnits(event);
      const endUnits = startUnits + newNoteLength();
      const ownNoteHere = (activeTrack.notes || [])
          .find((note) => startUnits >= note.step && startUnits < note.step + note.length);
      // Move and Select are both pure drag gestures (see handleNoteDragStart/
      // handleMarqueeSelectStart below) - no placement/removal preview,
      // since a plain click does nothing in either.
      if (pianoRollTool.value === 'move' || pianoRollTool.value === 'select') {
        showHoverPreview(event.currentTarget, pattern, row, null);
        return;
      }
      if (pianoRollTool.value === 'erase') {
        showHoverPreview(event.currentTarget, pattern, row, (ownNoteHere && ownNoteHere.midi === row.midi) ?
          {mode: 'remove', trackId: activeTrack.id, midi: row.midi, step,
            startUnits: ownNoteHere.step, endUnits: ownNoteHere.step + ownNoteHere.length} : null);
        return;
      }
      // A different pitch where this instrument already has a note falls
      // through to the same placeable check as an empty slot - a channel
      // can only hold one note at a time anyway, so clicking here replaces
      // whatever's there instead of being blocked by it (see
      // canPlaceNoteAt, and handlePatternCellClick which does the actual
      // replacing). Still flagged as its 'overwrite' mode (rather than
      // 'add') so hovering it reads as "this will replace what's here",
      // not indistinguishable from a genuinely empty slot.
      const placeable = canPlaceNoteAt(pattern, activeTrack, row, startUnits, endUnits);
      const mode = !placeable ? 'blocked' : (ownNoteHere ? 'overwrite' : 'add');
      showHoverPreview(event.currentTarget, pattern, row, {
        mode,
        trackId: activeTrack.id, midi: row.midi, step, startUnits, endUnits,
      });
    };
    const handleCellLeave = () => {
      hideHoverPreview();
    };

    const handlePatternCellClick = (song, pattern, row, step, stepCount, event) => {
      // A resize drag ends with the mouse released wherever the note's tip
      // was just dragged to, still over a real .piano-roll-cell - the
      // browser fires its  native "click" for that same mouseup right
      // after, landing on the cell underneath the (now-moved) resize
      // handle. Without this guard, that stray click hit the "clicking an
      // existing note removes it" branch below, deleting the note the
      // user had just finished resizing. See stopResize, which sets this
      // flag right as the drag ends and clears it shortly after. Also set
      // by stopNoteDrag below, same reasoning - a Move drag's mouseup
      // fires this same stray click too.
      if (suppressNextCellClick) return;
      if (step >= stepCount) return;
      const activeTrack = activeTrackFor(pattern);
      if (!activeTrack) return;

      const noteStartUnits = step * LENGTH_UNITS_PER_STEP + clickedSliceOffsetUnits(event);
      const noteEndUnits = noteStartUnits + newNoteLength();
      const ownNoteHere = (activeTrack.notes || [])
          .find((note) => noteStartUnits >= note.step && noteStartUnits < note.step + note.length);

      // Move and Select are both pure drag gestures (see handleNoteDragStart/
      // handleNoteDragMove/stopNoteDrag and handleMarqueeSelectStart/
      // handleMarqueeSelectMove/stopMarqueeSelect below) - a plain click
      // with no real drag does nothing in either, rather than falling
      // through to Draw's placement behavior.
      if (pianoRollTool.value === 'move' || pianoRollTool.value === 'select') return;

      // Erase removes whatever this track's note occupies THIS exact
      // row at the clicked slice - unlike Draw's placement below, this
      // doesn't require the note to be at the SAME pitch as the row clicked
      // (Erase only ever "sees" its track's notes on the row they're
      // actually drawn on anyway, since that's the only place a user could
      // click to trigger this in the first place).
      if (pianoRollTool.value === 'erase') {
        if (ownNoteHere && ownNoteHere.midi === row.midi) {
          activeTrack.notes = activeTrack.notes.filter((note) => note !== ownNoteHere);
          handleChildChange();
        }
        return;
      }
      // Blocking is checked against the EXACT slice range being placed, not
      // the whole step - a track is still monophonic (only one note playing
      // at any given instant), but several short, non-overlapping notes can
      // share one step at different slices (see the subdivision dropdown).
      // Only a DIFFERENT track sharing the channel can actually block this -
      // the active track's  note(s) overlapping this range (ownNoteHere
      // above, at a different pitch, or any other note of its  the wider
      // range happens to reach) get replaced below instead.
      if (!canPlaceNoteAt(pattern, activeTrack, row, noteStartUnits, noteEndUnits)) return;
      const soundEffect = trackSoundEffect(activeTrack);
      if (!soundEffect) return;
      // A click on a note of a voice at the pitch it already has leaves it as it is (its length and its words), so that a double-click can open its words.
      if (isVoiceInstrument(soundEffect) && ownNoteHere && ownNoteHere.midi === row.midi) return;
      const newNote = writeNote(activeTrack, row, noteStartUnits, newNoteLength());
      hideHoverPreview();
      handleChildChange();
      if (!isTrackMuted(song, pattern, activeTrack)) playTrackNote(song, pattern, activeTrack, newNote);
    };

    // Puts a note of the row's pitch on the track (a click of Draw, a key of a MIDI keyboard), in place of the track's notes it overlaps, and
    // returns it. The caller has checked that the place is free of the other tracks of the channel (canPlaceNoteAt).
    const writeNote = (activeTrack, row, noteStartUnits, length) => {
      const noteEndUnits = noteStartUnits + length;
      const soundEffect = trackSoundEffect(activeTrack);
      const audf = rowAudf(activeTrack, row);
      const ownOverlapping = (activeTrack.notes || []).filter((note) =>
        note.step < noteEndUnits && note.step + note.length > noteStartUnits);
      // Carries the replaced note's  volume-row override (see
      // handleVolumeBarPointerDown) forward onto the new note, rather than
      // silently dropping back to the instrument's default volume just
      // because the step got re-clicked (e.g. to change pitch) - a real
      // reported annoyance re-adjusting the volume bar after every pitch
      // tweak. The first overlapping note with an override wins; in
      // practice there's only ever one note under a clicked slice anyway.
      const preservedAudv = ownOverlapping.find((note) => Number.isInteger(note.audv));
      // (and the words of the note, so placing a note again at its place, as a double-click does, does not lose them)
      const preservedText = ownOverlapping.find((note) => note.text);
      if (ownOverlapping.length) {
        activeTrack.notes = activeTrack.notes.filter((note) => !ownOverlapping.includes(note));
      }
      const newNote = {step: noteStartUnits, midi: row.midi, audf, length};
      // Replacing an existing note (ownOverlapping.length) always keeps
      // exactly what WAS there - an explicit override if any overlapping
      // note had one (preservedAudv), else deliberately left unset (that
      // note was already playing at its instrument's  plain default,
      // and should stay there). A genuinely NEW note (nothing overlapping
      // at all) always starts unset too, deliberately NOT carrying
      // lastNoteAudv forward here - noteAudv's fallback (see
      // utils/music-notes.js) means an unset audv already plays at
      // whatever volume the instrument itself is set to on the Sound tab,
      // which is what a brand new note should start at, not whatever
      // custom volume was last set on some other, possibly differently-
      // voiced note (a real reported bug: placing a note on a freshly
      // selected instrument inherited an unrelated instrument's
      // custom volume instead of that instrument's actual base volume).
      if (ownOverlapping.length && preservedAudv) {
        newNote.audv = preservedAudv.audv;
      }
      if (preservedText && isVoiceInstrument(soundEffect)) newNote.text = preservedText.text;
      activeTrack.notes.push(newNote);
      lastNoteLength.value = newNote.length;
      lastNoteAudv.value = newNote.audv === undefined ? null : newNote.audv;
      return newNote;
    };

    // Plays a note of the track as the song would (a voice says it). holdSeconds: a key held on a MIDI keyboard (see previewPatternNote);
    // returns what stopPreviewNote stops (nothing for a voice).
    const playTrackNote = (song, pattern, activeTrack, note, holdSeconds = null) => {
      const soundEffect = trackSoundEffect(activeTrack);
      if (!soundEffect) return [];
      if (isVoiceInstrument(soundEffect)) {
        sayNote(note, soundEffect, effectiveTempo(song, pattern));
        return [];
      }
      const played = playedSound(activeTrack, soundEffect);
      return previewPatternNote({
        audc: played.audc,
        audf: note.audf == null ? played.audf : note.audf,
        audv: noteAudv(note, played),
        arpeggio: played.arpeggio,
        arpeggioDivision: played.arpeggioDivision,
        arpeggioInterval: played.arpeggioInterval,
        arpeggioRange: played.arpeggioRange,
        soundEffect: played, midi: note.midi, tia: trackUsesTia(activeTrack),
        tempo: effectiveTempo(song, pattern), holdSeconds,
      });
    };

    // Move tool - repositions an existing note to a different pitch/step,
    // rather than resizing it (startResize/handleResizeMove/stopResize
    // below) or toggling it on/off (handlePatternCellClick's Draw/Erase
    // branches). Same window-level mousedown/mousemove/mouseup shape as
    // those, and the same "capture once at drag start, re-derive from a
    // live clientX/clientY delta every move" reasoning startResize's
    // comment gives - startRowIndex/startStep never change mid-drag, only
    // the live delta does.
    const movingNote = ref(null);
    // Plays the note's sound at its CURRENT (post-move) pitch - same
    // audio feedback placing a fresh note already gives (see
    // handlePatternCellClick's previewPatternNote call), so dragging an
    // existing one to a new pitch/step is just as audible as placing it
    // there fresh would have been.
    const playDraggedNotePreview = (moving) => {
      const {note, track, pattern, song} = moving;
      const soundEffect = trackSoundEffect(track);
      if (!soundEffect || isTrackMuted(song, pattern, track)) return;
      // A note of a voice is heard as its voice, not as a sound of the console.
      if (isVoiceInstrument(soundEffect)) {
        sayNote(note, soundEffect, effectiveTempo(song, pattern));
        return;
      }
      const audf = rowAudf(track, {midi: note.midi});
      const played = playedSound(track, soundEffect);
      previewPatternNote({
        audc: played.audc,
        audf: audf == null ? played.audf : audf,
        audv: noteAudv(note, played),
        arpeggio: played.arpeggio,
        arpeggioDivision: played.arpeggioDivision,
        arpeggioInterval: played.arpeggioInterval,
        arpeggioRange: played.arpeggioRange,
        soundEffect: played, midi: note.midi, tia: trackUsesTia(track),
        tempo: effectiveTempo(song, pattern),
      });
    };
    const handleNoteDragMove = (event) => {
      if (!movingNote.value) return;
      const {note, track, pattern, startClientX, startClientY, stepCount, group} = movingNote.value;
      // Both deltas are always measured from the FIXED drag-start point
      // (startClientX/startClientY/startStep/startRowIndex, captured once
      // in handleCellMouseDown and never rebased mid-drag) - same "re-derive
      // from the live total delta, don't accumulate tick-to-tick" reasoning
      // startResize's handleResizeMove already uses. Rebasing those on
      // every move (an earlier version of this code did) rounds each
      // individual tick's tiny delta to zero against snapUnits/one row
      // independently, instead of letting a slow drag's movement actually
      // accumulate across ticks - confirmed as a real reported bug ("note
      // drag isn't keeping up with mouse position"). Both deltas are
      // computed ONCE here, from the clicked (primary) note's start
      // position, then applied identically to every note in the group below
      // - that's what keeps a multi-note selection moving as one rigid
      // shape instead of each note re-deriving its delta independently.
      const snapUnits = subdivisionUnitLength();
      const rawDeltaUnits = ((event.clientX - startClientX) / cellWidthPx()) * LENGTH_UNITS_PER_STEP;
      const deltaUnits = Math.round(rawDeltaUnits / snapUnits) * snapUnits;
      // Rows read top-to-bottom in currentSharedNoteRows() order, same as the
      // template's v-for - dragging DOWN on screen means a LATER row
      // index, so the row delta (not the step delta above) is added, not
      // subtracted.
      const deltaRows = Math.round((event.clientY - startClientY) / PIANO_ROLL_ROW_HEIGHT_PX);
      group.forEach((member) => {
        const maxStartUnits = Math.max(0, stepCount * LENGTH_UNITS_PER_STEP - member.note.length);
        member.note.step = Math.max(0, Math.min(maxStartUnits, member.startStep + deltaUnits));
        const newRowIndex = Math.max(0, Math.min(currentSharedNoteRows().length - 1, member.startRowIndex + deltaRows));
        const newRow = currentSharedNoteRows()[newRowIndex];
        // A row this track's instrument can't actually play (rowIsAvailable -
        // see canPlaceNoteAt) is skipped rather than landing there anyway -
        // this one note just stops following the cursor vertically past
        // that point (independently of the rest of the group), same as it's
        // blocked from ever being PLACED on such a row in the first place.
        // Still measured from the same fixed startRowIndex origin every
        // time, so it picks back up immediately once the cursor returns to
        // a valid row, rather than staying stuck offset from wherever it
        // last successfully landed.
        if (canPlaceNoteAt(pattern, track, newRow, member.note.step, member.note.step + member.note.length)) {
          member.note.midi = newRow.midi;
          member.note.audf = rowAudf(track, newRow);
        }
      });
      // Only the primary (actually clicked) note plays back, even when
      // dragging a whole group - every selected note retriggering together
      // on each tick would read as a noisy chord smear, not useful feedback
      // about where THIS drag is landing.
      if (note.step !== movingNote.value.lastPlayedStep || note.midi !== movingNote.value.lastPlayedMidi) {
        movingNote.value.lastPlayedStep = note.step;
        movingNote.value.lastPlayedMidi = note.midi;
        playDraggedNotePreview(movingNote.value);
      }
      forceUpdate();
    };
    const stopNoteDrag = () => {
      if (!movingNote.value) return;
      const {track, group} = movingNote.value;
      const movedNotes = group.map((member) => member.note);
      // Same "clean up whatever this note now overlaps" reasoning
      // handlePatternCellClick's ownOverlapping removal uses when
      // PLACING a note - a note dragged on top of another of this same
      // track would otherwise leave two overlapping notes behind, which
      // nothing else in this file expects to ever exist. Every OTHER moved
      // note is exempted from this check (not just the one being tested
      // against) - two selected notes dragged so they now overlap EACH
      // OTHER should stay exactly as dragged, not have one silently delete
      // the other.
      track.notes = track.notes.filter((other) => movedNotes.includes(other) ||
        movedNotes.every((note) => other.step >= note.step + note.length || other.step + other.length <= note.step));
      const primary = movingNote.value.note;
      lastNoteLength.value = primary.length;
      lastNoteAudv.value = primary.audv === undefined ? null : primary.audv;
      movingNote.value = null;
      handleChildChange();
      window.removeEventListener('mousemove', handleNoteDragMove);
      window.removeEventListener('mouseup', stopNoteDrag);
      // See handlePatternCellClick's  comment - suppresses the stray
      // click this same mouseup generates on the cell underneath it.
      suppressNextCellClick = true;
      window.setTimeout(() => {
        suppressNextCellClick = false;
      }, 0);
    };
    // Select tool - drags a rectangular marquee across the grid and selects
    // every one of the ACTIVE TRACK's notes it overlaps, for the Move
    // tool (handleCellMouseDown above) to drag as one group afterward. Same
    // window-level mousedown/mousemove/mouseup shape as every other piano
    // roll drag here, but doesn't touch any note directly itself - purely a
    // selection gesture.
    const marqueeSelecting = ref(null);
    // Clamps the drawn box to the grid's rect (see handleMarqueeSelect-
    // Start's gridRect comment) - the drag's raw clientX/clientY corners
    // are otherwise free to run past the grid into the row-label column or
    // the step-ruler header above, which looked like it was "highlighting"
    // that text even though neither is actually part of the selection.
    const marqueeBoxStyle = (marquee) => {
      const {startClientX, startClientY, currentClientX, currentClientY, gridRect} = marquee;
      let left = Math.min(startClientX, currentClientX);
      let right = Math.max(startClientX, currentClientX);
      let top = Math.min(startClientY, currentClientY);
      let bottom = Math.max(startClientY, currentClientY);
      if (gridRect) {
        left = Math.max(left, gridRect.left);
        right = Math.min(right, gridRect.right);
        top = Math.max(top, gridRect.top);
        bottom = Math.min(bottom, gridRect.bottom);
      }
      return {
        left: `${left}px`,
        top: `${top}px`,
        width: `${Math.max(0, right - left)}px`,
        height: `${Math.max(0, bottom - top)}px`,
      };
    };
    const handleMarqueeSelectMove = (event) => {
      if (!marqueeSelecting.value) return;
      marqueeSelecting.value.currentClientX = event.clientX;
      marqueeSelecting.value.currentClientY = event.clientY;
      forceUpdate();
    };
    const stopMarqueeSelect = () => {
      if (!marqueeSelecting.value) return;
      const {track, startClientX, startClientY, currentClientX, currentClientY, startRowIndex, startUnits} =
        marqueeSelecting.value;
      // Same fixed-origin delta math as the Move tool's drag (see
      // handleNoteDragMove) - converts the live end corner back into a row-
      // index range and a unit range, both inclusive of whichever corner is
      // actually "first" (a marquee can be dragged in any of the 4
      // directions from its starting corner).
      const deltaRows = Math.round((currentClientY - startClientY) / PIANO_ROLL_ROW_HEIGHT_PX);
      const endRowIndex = Math.max(0, Math.min(currentSharedNoteRows().length - 1, startRowIndex + deltaRows));
      const minRowIndex = Math.min(startRowIndex, endRowIndex);
      const maxRowIndex = Math.max(startRowIndex, endRowIndex);
      const deltaUnits = ((currentClientX - startClientX) / cellWidthPx()) * LENGTH_UNITS_PER_STEP;
      const minUnits = Math.min(startUnits, startUnits + deltaUnits);
      const maxUnits = Math.max(startUnits, startUnits + deltaUnits);
      const selectedMidis = new Set(currentSharedNoteRows().slice(minRowIndex, maxRowIndex + 1).map((r) => r.midi));
      // note.step < maxUnits && note.step + note.length > minUnits - tests
      // each note's REAL [step, step+length) range against the marquee,
      // not the step column(s) it happens to sit in, so a short note only
      // gets selected once the marquee actually overlaps ITS extent
      // (see startUnits' comment on why the marquee's start corner is
      // slice-accurate rather than step-accurate too - confirmed as a real
      // reported bug otherwise, "only notes should be selected, not the
      // steps they're in").
      pianoRollSelection.value = new Set((track.notes || []).filter((note) =>
        selectedMidis.has(note.midi) && note.step < maxUnits && note.step + note.length > minUnits));
      marqueeSelecting.value = null;
      window.removeEventListener('mousemove', handleMarqueeSelectMove);
      window.removeEventListener('mouseup', stopMarqueeSelect);
    };
    const handleMarqueeSelectStart = (pattern, track, row, step, event) => {
      const startRowIndex = currentSharedNoteRows().findIndex((candidate) => candidate.midi === row.midi);
      // Captured once up front (fixed-positioned, so it needs no re-
      // measuring mid-drag - internal scrolling moves the grid's content,
      // not the grid's viewport rect) and used to clamp the drawn box below:
      // without this, the box's raw clientX/clientY corners could extend
      // past the grid into the row-label column or the step-ruler header,
      // visually "highlighting" text that was never actually selectable.
      const gridEl = event.currentTarget.closest('.piano-roll');
      marqueeSelecting.value = {
        pattern, track, startRowIndex, gridRect: gridEl ? gridEl.getBoundingClientRect() : null,
        // The precise slice-snapped unit position within the clicked step
        // (same helper handlePatternCellClick/handleCellHover already use
        // for note placement itself), not just that step's left edge -
        // confirmed as a real reported bug otherwise: starting the marquee
        // from a whole step boundary made its selection effectively
        // step-granular instead of note-granular, even though the final
        // note-overlap test (stopMarqueeSelect) already compared against
        // each note's real length.
        startUnits: step * LENGTH_UNITS_PER_STEP + clickedSliceOffsetUnits(event),
        startClientX: event.clientX, startClientY: event.clientY,
        currentClientX: event.clientX, currentClientY: event.clientY,
      };
      window.addEventListener('mousemove', handleMarqueeSelectMove);
      window.addEventListener('mouseup', stopMarqueeSelect);
    };

    // Wired to the cell's @mousedown (not @click - a drag has to start
    // capturing movement from the very first pixel, not wait for a full
    // click to complete) - same "resolve the note under this exact
    // row/slice by hand" lookup handlePatternCellClick's ownNoteHere
    // uses, since nothing else already has this note reference in hand at
    // mousedown time.
    const handleCellMouseDown = (song, pattern, row, step, stepCount, event) => {
      // Without this, dragging a Move/Select gesture across the grid also
      // runs the browser's native text-selection drag underneath it -
      // highlighting the row labels' note names (and anything else text
      // under the cursor) and fighting the custom drag for every mousemove,
      // which is what made the marquee box/dragged note visibly lag behind
      // the real cursor position.
      event.preventDefault();
      if (step >= stepCount) return;
      const track = activeTrackFor(pattern);
      if (!track) return;
      const startUnits = step * LENGTH_UNITS_PER_STEP + clickedSliceOffsetUnits(event);
      const note = (track.notes || [])
          .find((candidate) => startUnits >= candidate.step && startUnits < candidate.step + candidate.length);
      if (pianoRollTool.value === 'select') {
        handleMarqueeSelectStart(pattern, track, row, step, event);
        return;
      }
      if (pianoRollTool.value !== 'move') return;
      if (!note || note.midi !== row.midi) return;
      // Dragging a note that's part of a bigger marquee selection (Select
      // tool - see pianoRollSelection/isNoteSelected) moves the WHOLE
      // selection together, not just the one actually clicked - a lone
      // selected note (or clicking one NOT in the current selection at all)
      // still just moves itself, same as before Select existed.
      const notesToMove = (isNoteSelected(note) && pianoRollSelection.value.size > 1) ?
        [...pianoRollSelection.value] : [note];
      const group = notesToMove.map((groupNote) => ({
        note: groupNote,
        startStep: groupNote.step,
        startRowIndex: currentSharedNoteRows().findIndex((candidate) => candidate.midi === groupNote.midi),
      }));
      movingNote.value = {
        note, track, row, pattern, song, group,
        startClientX: event.clientX,
        startClientY: event.clientY,
        stepCount,
        // The (step, midi) pair last actually sounded during this drag -
        // see handleNoteDragMove's playDraggedNotePreview, which only
        // re-triggers playback when either actually changes, not on every
        // single mousemove tick.
        lastPlayedStep: note.step,
        lastPlayedMidi: note.midi,
      };
      playDraggedNotePreview(movingNote.value);
      window.addEventListener('mousemove', handleNoteDragMove);
      window.addEventListener('mouseup', stopNoteDrag);
    };

    // Dragging a held note's right edge changes its length, independent of
    // the instrument preset's  Duration field - length is in
    // LENGTH_UNITS_PER_STEP units, snapped to whatever the subdivision
    // dropdown is currently set to (so a drag can produce a note shorter
    // than one full step, not just whole steps).
    const resizing = ref(null);
    // See handlePatternCellClick's  comment - suppresses the one stray
    // click a resize drag's mouseup generates on the cell underneath it.
    let suppressNextCellClick = false;
    const handleResizeMove = (event) => {
      if (!resizing.value) return;
      const {note, startClientX, startLength, maxLength, snapUnits} = resizing.value;
      const rawDeltaUnits = ((event.clientX - startClientX) / cellWidthPx()) * LENGTH_UNITS_PER_STEP;
      const deltaUnits = Math.round(rawDeltaUnits / snapUnits) * snapUnits;
      note.length = Math.min(maxLength, Math.max(snapUnits, startLength + deltaUnits));
      forceUpdate();
    };
    const stopResize = () => {
      if (!resizing.value) return;
      // See newNoteLength's  comment - grabbing a note's resize handle
      // counts as "interacting with" that note, same as placing one fresh,
      // EVEN if the mouse never actually moves (mouseup still fires stopResize
      // regardless of whether handleResizeMove ever ran) - both this note's
      // length AND its  volume (whatever it already was, override or
      // not) carry forward, not just whichever one this particular gesture
      // happens to edit.
      lastNoteLength.value = resizing.value.note.length;
      lastNoteAudv.value = resizing.value.note.audv === undefined ? null : resizing.value.note.audv;
      resizing.value = null;
      handleChildChange();
      window.removeEventListener('mousemove', handleResizeMove);
      window.removeEventListener('mouseup', stopResize);
      suppressNextCellClick = true;
      window.setTimeout(() => {
        suppressNextCellClick = false;
      }, 0);
    };
    const startResize = (pattern, track, note, stepCount, event) => {
      if (!note) return;
      // Both .step values are already in LENGTH_UNITS_PER_STEP units, so
      // this comparison/boundary is too - only the stepCount fallback (a
      // whole-step count) needs converting to match. A channel is
      // monophonic, so growing this note can't be dragged past whichever
      // comes first: this same track's  next note, OR a different
      // track's note sharing this same channel (see canPlaceNoteAt, which
      // already blocks a brand new note the same way - resizing an existing
      // one was missing that same check).
      const laterUnits = [];
      track.notes.forEach((other) => {
        if (other !== note && other.step > note.step) laterUnits.push(other.step);
      });
      (pattern.tracks || []).forEach((otherTrack) => {
        if (otherTrack === track || otherTrack.channel !== track.channel) return;
        (otherTrack.notes || []).forEach((other) => {
          if (other.step > note.step) laterUnits.push(other.step);
        });
      });
      const boundaryUnits = laterUnits.length ? Math.min(...laterUnits) : stepCount * LENGTH_UNITS_PER_STEP;
      resizing.value = {
        note,
        startClientX: event.clientX,
        startLength: note.length,
        maxLength: boundaryUnits - note.step,
        snapUnits: subdivisionUnitLength(),
      };
      window.addEventListener('mousemove', handleResizeMove);
      window.addEventListener('mouseup', stopResize);
    };

    // Dragging a volume bar - same window-level mousemove/mouseup shape as
    // startResize/handleResizeMove/stopResize above, just mapping the
    // cursor's Y position (relative to the cell's  top/height, captured
    // once at mousedown rather than re-measured every move, since the
    // cell's  position can't change mid-drag) to a percentage of the
    // instrument's  base volume (baseAudv, captured at mousedown too)
    // instead of an X-delta to a note length. top=100% (as loud as the
    // instrument's  base volume), bottom=0% (silent) - dragging can
    // never make a note louder than its  instrument's base, only
    // quieter, matching "100%" reading as "this note's  instrument
    // volume, unchanged."
    const volumeDragging = ref(null);
    const handleVolumeBarMove = (event) => {
      if (!volumeDragging.value) return;
      const {note, top, height, baseAudv} = volumeDragging.value;
      const fraction = 1 - Math.max(0, Math.min(1, (event.clientY - top) / height));
      note.audv = Math.round(fraction * baseAudv);
      forceUpdate();
    };
    const stopVolumeDrag = () => {
      if (!volumeDragging.value) return;
      // See lastNoteAudv's  comment - dragging a note's volume counts as
      // "editing" it too, same as placing one fresh.
      lastNoteAudv.value = volumeDragging.value.note.audv;
      volumeDragging.value = null;
      handleChildChange();
      window.removeEventListener('mousemove', handleVolumeBarMove);
      window.removeEventListener('mouseup', stopVolumeDrag);
    };
    // The note itself now comes straight from the template's  v-for
    // (see volumeBarNotesAt) rather than being looked up here by step -
    // several notes can share one step (different slices), so a step
    // number alone is no longer enough to say which one a drag meant.
    const handleVolumeBarPointerDown = (note, pattern, event) => {
      const activeTrack = activeTrackFor(pattern);
      const soundEffect = activeTrack && trackSoundEffect(activeTrack);
      const baseAudv = soundEffect ? (Number(soundEffect.audv) || 0) : 0;
      // The drag now starts from the handle strip (see the template - only
      // it shows the ns-resize cursor, not the whole column), so the full
      // column's  rect has to be found by walking up to it rather than
      // reading event.currentTarget directly.
      const rect = event.currentTarget.closest('.piano-roll-volume-cell').getBoundingClientRect();
      volumeDragging.value = {note, top: rect.top, height: rect.height, baseAudv};
      // Sets the value immediately from the click position itself, not
      // just once a drag actually moves - a plain click (no drag at all)
      // still sets the bar to wherever it was clicked, matching how a
      // typical fader/slider responds to a direct click.
      handleVolumeBarMove(event);
      window.addEventListener('mousemove', handleVolumeBarMove);
      window.addEventListener('mouseup', stopVolumeDrag);
    };

    // Typing an exact value into the volume row's  number field (see the
    // template - only rendered on a note's  start step, same as the
    // label it replaces) - same target field (note.audv, an absolute 0-15
    // AUDV value) as dragging the bar, just entered as a percentage of the
    // instrument's  base volume instead of derived from cursor position.
    // Clamped to 100, same as dragging already was - a note can never be
    // set louder than the instrument's base volume this way, matching
    // notePercentOf's display clamp (a project with older data already
    // stored above that ceiling still reads as capped, not just new edits).
    const handleVolumePercentChange = (note, pattern, event) => {
      const activeTrack = activeTrackFor(pattern);
      const soundEffect = activeTrack && trackSoundEffect(activeTrack);
      const baseAudv = soundEffect ? (Number(soundEffect.audv) || 0) : 0;
      const percent = Math.max(0, Math.min(100, Number(event.target.value) || 0));
      note.audv = Math.max(0, Math.min(15, Math.round((percent / 100) * baseAudv)));
      // See lastNoteAudv's  comment - typing a note's volume counts as
      // "editing" it too, same as dragging or placing one fresh.
      lastNoteAudv.value = note.audv;
      handleChildChange();
      forceUpdate();
    };
    onBeforeUnmount(() => {
      window.removeEventListener('mousemove', handleResizeMove);
      window.removeEventListener('mouseup', stopResize);
      window.removeEventListener('mousemove', handleVolumeBarMove);
      window.removeEventListener('mouseup', stopVolumeDrag);
      window.removeEventListener('resize', handleWindowResize);
      window.removeEventListener('mousemove', handlePianoRollResizeMove);
      window.removeEventListener('mouseup', stopPianoRollResize);
      window.removeEventListener('mousemove', handleNoteDragMove);
      window.removeEventListener('mouseup', stopNoteDrag);
      window.removeEventListener('mousemove', handleMarqueeSelectMove);
      window.removeEventListener('mouseup', stopMarqueeSelect);
      window.removeEventListener('keydown', handlePianoRollToolHotkey);
      // (A fit that is still waiting for the piano roll to be shown is cancelled.)
      fitZoomRequest++;
    });

    // So 100% already reads as "fit" on first load/navigation too, not only
    // after some later interaction - and keeps fitting if the browser
    // window itself is resized. Only the single active song is ever
    // rendered now (see activeSong below), so there's nothing to loop over.
    const handleWindowResize = () => {
      const song = activeSong();
      if (song) recalculateFitBaseWidth(song, activePattern(song));
    };
    // Every time the tab opens: the zoom is kept from the last time (one value for every song), so it is fitted to the pattern shown.
    const fitZoomOnOpen = () => {
      const song = activeSong();
      if (song) fitZoomWhenShown(song.id);
    };

    // A MIDI keyboard (utils/midi-input.js): a key plays its note with the instrument being edited (its row of the piano roll); a key the
    // instrument has no row for is silent and its row's label flashes red. An instrument with no notes (a drum: only the Hit row) plays its Hit
    // on every key. Record: while the pattern plays, a key writes its note where the playhead was when it went down (on the snap), as long
    // as it is held. Step by step: a key writes its note at the cursor (the playhead set on the ruler; the Left and Right keys move it a step)
    // and moves the cursor on by the note's length, back to the start past the end of the pattern.
    const MIDI_STORAGE_KEY = 'vcs-game-maker.musicMidiInput';
    // The longest a held key sounds.
    const MIDI_HOLD_SECONDS = 8;
    const MIDI_MISS_FLASH_MS = 400;
    const midiAvailable = midiSupported();
    const midiOn = ref(false);
    const midiInputCount = ref(0);
    const midiError = ref('');
    const midiRecord = ref(false);
    const midiStepMode = ref(false);
    const midiMissRows = ref({});
    let stopMidi = null;
    // The keys held: note number -> {song, pattern, track, row, sources, startUnits (where a recorded note starts, else null)}.
    const heldMidiKeys = new Map();

    const midiRowFor = (track, note) => {
      const rows = currentSharedNoteRows();
      const hit = rows.find((row) => row.midi === 'hit');
      if (hit && rowIsAvailable(track, hit)) return {row: hit};
      const row = rows.find((candidate) => candidate.midi === note);
      return {row: row && rowIsAvailable(track, row) ? row : null, missed: row || null};
    };
    const flashMidiMiss = (row) => {
      midiMissRows.value = {...midiMissRows.value, [row.midi]: true};
      window.setTimeout(() => {
        const next = {...midiMissRows.value};
        delete next[row.midi];
        midiMissRows.value = next;
      }, MIDI_MISS_FLASH_MS);
    };
    const patternEndUnits = (pattern) => stepsFor(pattern) * LENGTH_UNITS_PER_STEP;
    const snapMidiUnits = (units) => {
      const unit = subdivisionUnitLength();
      return Math.round(units / unit) * unit;
    };
    // Shows the cursor (the playhead set on the ruler) in the piano roll's scrolled view.
    const scrollCursorIntoView = (units) => {
      const scroller = [...document.querySelectorAll('.piano-roll-scroll')].find((element) => element.offsetParent);
      if (!scroller) return;
      const cell = cellWidthPx();
      const x = (units / LENGTH_UNITS_PER_STEP) * cell;
      const visible = scroller.clientWidth - PIANO_ROLL_LABEL_WIDTH;
      if (x < scroller.scrollLeft) scroller.scrollLeft = Math.max(0, x - cell);
      else if (x + cell > scroller.scrollLeft + visible) scroller.scrollLeft = x + 2 * cell - visible;
    };
    const setPatternCursor = (pattern, units) => {
      patternSeekUnits.value = {...patternSeekUnits.value, [pattern.id]: units};
      nextTick(() => scrollCursorIntoView(units));
    };
    // Writes a note from the MIDI keyboard where the channel's other rows leave room for it (as a click of Draw does).
    const writeMidiNote = (pattern, track, row, startUnits, length) => {
      if (length <= 0 || !canPlaceNoteAt(pattern, track, row, startUnits, startUnits + length)) return null;
      const note = writeNote(track, row, startUnits, length);
      handleChildChange();
      forceUpdate();
      return note;
    };

    const handleMidiNoteOff = (note) => {
      const held = heldMidiKeys.get(note);
      if (!held) return;
      heldMidiKeys.delete(note);
      stopPreviewNote(held.sources);
      if (held.startUnits === null) return;
      const {pattern, track, row, startUnits} = held;
      const end = patternEndUnits(pattern);
      const head = getPlaybackHead();
      // (Let go after the pattern came round again, or stopped: the note goes on to the end of the pattern.)
      const stopUnits = head && head.patternId === pattern.id && head.elapsedUnits > startUnits ? head.elapsedUnits : end;
      const length = Math.min(end - startUnits, Math.max(subdivisionUnitLength(), snapMidiUnits(stopUnits - startUnits)));
      writeMidiNote(pattern, track, row, startUnits, length);
    };
    const handleMidiNoteOn = (note) => {
      const song = activeSong();
      const pattern = song && activePattern(song);
      const track = pattern && activeTrackFor(pattern);
      if (!track || !trackSoundEffect(track)) return;
      const {row, missed} = midiRowFor(track, note);
      if (!row) {
        if (missed) flashMidiMiss(missed);
        return;
      }
      handleMidiNoteOff(note);
      const held = {song, pattern, track, row, sources: [], startUnits: null};
      let played = {midi: row.midi, audf: rowAudf(track, row), length: newNoteLength()};
      if (midiStepMode.value) {
        const end = patternEndUnits(pattern);
        const start = Math.min(patternSeekUnits.value[pattern.id] ?? 0, end - 1);
        played = writeMidiNote(pattern, track, row, start, Math.min(newNoteLength(), end - start)) || played;
        const next = start + newNoteLength();
        setPatternCursor(pattern, next >= end ? 0 : next);
      } else if (midiRecord.value && playingPatternId.value === pattern.id) {
        const head = getPlaybackHead();
        if (head && head.patternId === pattern.id) {
          const start = snapMidiUnits(head.elapsedUnits);
          held.startUnits = start >= patternEndUnits(pattern) ? 0 : start;
        }
      }
      if (!isTrackMuted(song, pattern, track)) held.sources = playTrackNote(song, pattern, track, played, MIDI_HOLD_SECONDS);
      heldMidiKeys.set(note, held);
    };
    const releaseMidiKeys = () => {
      heldMidiKeys.forEach((held) => stopPreviewNote(held.sources));
      heldMidiKeys.clear();
    };

    const startMidi = async () => {
      if (stopMidi || !midiAvailable) return;
      midiError.value = '';
      try {
        stopMidi = await startMidiInput({
          onNoteOn: handleMidiNoteOn,
          onNoteOff: handleMidiNoteOff,
          onInputsChange: (count) => {
            midiInputCount.value = count;
          },
        });
        midiOn.value = true;
        window.localStorage.setItem(MIDI_STORAGE_KEY, 'true');
      } catch (e) {
        midiError.value = e && e.message ? e.message : String(e);
        midiOn.value = false;
      }
    };
    const stopMidiInput = () => {
      if (stopMidi) stopMidi();
      stopMidi = null;
      releaseMidiKeys();
      midiOn.value = false;
      midiRecord.value = false;
      midiStepMode.value = false;
    };
    const handleToggleMidi = () => {
      if (midiOn.value) {
        stopMidiInput();
        window.localStorage.setItem(MIDI_STORAGE_KEY, 'false');
      } else {
        startMidi();
      }
    };
    const midiTitle = () => {
      if (!midiAvailable) return 'MIDI keyboard: this browser has no Web MIDI';
      if (midiError.value) return `MIDI keyboard: could not start (${midiError.value}). Click to try again`;
      if (!midiOn.value) return 'MIDI keyboard (off): click to play the instrument being edited from a MIDI keyboard';
      return `MIDI keyboard (on, ${midiInputCount.value} ${midiInputCount.value === 1 ? 'input' : 'inputs'}): ` +
        'keys play the instrument being edited; a key it cannot play flashes its row red. Click to turn off';
    };
    const handleToggleMidiRecord = async (song) => {
      if (midiRecord.value) {
        midiRecord.value = false;
        return;
      }
      await startMidi();
      if (!midiOn.value) return;
      midiStepMode.value = false;
      midiRecord.value = true;
      const pattern = activePattern(song);
      if (pattern && playingPatternId.value !== pattern.id) handlePlayPattern(song, pattern);
    };
    const handleToggleMidiStepMode = async (song) => {
      if (midiStepMode.value) {
        midiStepMode.value = false;
        return;
      }
      await startMidi();
      if (!midiOn.value) return;
      midiRecord.value = false;
      midiStepMode.value = true;
      const pattern = activePattern(song);
      if (pattern) setPatternCursor(pattern, patternSeekUnits.value[pattern.id] ?? 0);
    };
    // The Left and Right keys: the cursor a step back or on.
    const moveCursorByStep = (direction) => {
      const song = activeSong();
      const pattern = song && activePattern(song);
      if (!pattern) return false;
      const end = patternEndUnits(pattern);
      const units = Math.max(0, Math.min(end - 1, (patternSeekUnits.value[pattern.id] ?? 0) + direction * LENGTH_UNITS_PER_STEP));
      setPatternCursor(pattern, units);
      if (playingPatternId.value === pattern.id) handlePlayPattern(song, pattern, units);
      return true;
    };
    onMounted(() => {
      if (midiAvailable && window.localStorage.getItem(MIDI_STORAGE_KEY) === 'true') startMidi();
    });
    onBeforeUnmount(stopMidiInput);

    // Same letters as GraphicEditorToolbar.vue's Move/Pencil/Eraser/
    // Rectangle select hotkeys (V/B/E/M) - see that component's
    // TOOL_HOTKEYS - so a user who already reaches for those on the graphic
    // tabs doesn't have to learn a second set just for the piano roll's
    // Move/Draw/Erase/Rectangle select.
    const PIANO_ROLL_TOOL_HOTKEYS = {v: 'move', b: 'draw', e: 'erase', m: 'select'};
    // Space/Shift+Space play/stop the song/pattern-preview (song and
    // pattern-preview playback are mutually exclusive - see handleStop's
    // comment - so either key's "stop" half can just call the one shared
    // handleStop regardless of which is currently playing). Shift+E/
    // Shift+I export/import the active PATTERN (not the whole song - no
    // unshifted letter is free for a second export/import target, and the
    // pattern is what you're actively looking at/editing, matching
    // Shift+Space's pattern-preview target) - checked ahead of the
    // plain 'e' tool-hotkey lookup below, same as GraphicEditorToolbar.vue's
    // Shift+E/Shift+I checks run ahead of its Eraser lookup.
    const handlePianoRollToolHotkey = (event) => {
      const history = undoRedoKind(event);
      if (history) {
        const song = activeSong();
        const pattern = song && activePattern(song);
        const can = history === 'undo' ?
          reorderCanUndo.value || (pattern && canUndoPattern(pattern)) :
          reorderCanRedo.value || (pattern && canRedoPattern(pattern));
        if (can) {
          event.preventDefault();
          (history === 'undo' ? handleUndoPattern : handleRedoPattern)(song, pattern);
        }
        return;
      }
      // event.repeat - skips the synthetic keydowns the OS fires while a
      // key is held, same reasoning as SoundFXEditor.vue's
      // handleSoundFxPlaybackHotkey: without this, holding Space/
      // Shift+Space kept re-triggering Play dozens of times a second
      // instead of once per actual press.
      if (event.repeat) return;
      // Same "skip Ctrl/Cmd/Alt combos and real text fields" guards as
      // GraphicEditorToolbar.vue's handleToolHotkey.
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target;
      const tag = target && target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || (target && target.isContentEditable)) return;

      const song = activeSong();
      if (event.key === ' ') {
        event.preventDefault();
        if (!song) return;
        if (event.shiftKey) {
          const pattern = activePattern(song);
          if (!pattern) return;
          if (playingPatternId.value === pattern.id) handleStop();
          else handlePlayPattern(song, pattern);
        } else if (playingSongId.value === song.id) {
          handleStop();
        } else {
          handlePlaySong(song);
        }
        return;
      }
      if (event.key.toLowerCase() === 'e' && event.shiftKey) {
        event.preventDefault();
        const pattern = song && activePattern(song);
        if (pattern) handleExportPattern(pattern);
        return;
      }
      if (event.key.toLowerCase() === 'i' && event.shiftKey) {
        event.preventDefault();
        const pattern = song && activePattern(song);
        if (song && pattern) handleImportPattern(song, pattern);
        return;
      }

      if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && !event.shiftKey && !(target.getAttribute && target.getAttribute('role') === 'slider')) {
        if (moveCursorByStep(event.key === 'ArrowLeft' ? -1 : 1)) event.preventDefault();
        return;
      }

      const tool = PIANO_ROLL_TOOL_HOTKEYS[event.key.toLowerCase()];
      if (!tool) return;
      event.preventDefault();
      setPianoRollTool(tool);
    };

    onMounted(() => {
      warmVoiceNotes();
      handleWindowResize();
      fitZoomOnOpen();
      window.addEventListener('resize', handleWindowResize);
      window.addEventListener('keydown', handlePianoRollToolHotkey);
    });

    // The ROM bytes of each song's note data (see utils/graphic-bytes.js), beside its ID: worked out when the songs change (not on each redraw,
    // which comes every frame while a song plays).
    const measuredGraphicBytes = useMeasuredGraphicBytes();
    const songBytesEstimates = computed(() => Object.fromEntries((activeSongArray.value || []).map((song) => [song.id, songNoteDataBytesEstimate(song)])));
    return {
      measuredGraphicBytes, songBytesEstimates,
      state, handleChildChange, handleChangeSubdivision, snapEnabled, handleToggleSnap,
      pianoRollTool, setPianoRollTool, handleCellMouseDown,
      midiAvailable, midiOn, midiRecord, midiStepMode, midiMissRows, midiTitle, handleToggleMidi, handleToggleMidiRecord, handleToggleMidiStepMode,
      pianoRollSelection, isNoteSelected, marqueeSelecting, marqueeBoxStyle,
      handleTempoChange, minTempo: MIN_TEMPO, maxTempo: MAX_TEMPO,
      handleAddSong, handleDeleteSong, handleDuplicateSong, handleExportSong, handleExportSongMidi, handleImportSong, midiImport, midiImportChannelItems, midiImportInstrumentItems, handleImportSongMidi, handleApplyMidiImport, handleExportSongBank, handleImportSongBank,
      activeSongId, activeSong, activeSongArray, setActiveSong, songName, songOptions, handleSongFieldChange,
      handleAddPattern, handleDuplicatePattern, handleDeletePattern, handleStepCountChange, handleStepCountTyping,
      handlePatternFieldChange,
      canUndoPattern, canRedoPattern, handleUndoPattern, handleRedoPattern, reorderCanUndo, reorderCanRedo, UNDO_TITLE, REDO_TITLE,
      canToolbarHistory, handleToolbarHistory,
      handleExportPattern, handleImportPattern,
      handleAddTrack, handleDeleteTrack, copiedTrackNotes, handleCopyTrack, handlePasteTrack,
      handleAddSequenceStep, handleRemoveSequenceGroup,
      playlistLanes, clipsOnLane, clipStyle, clipBlocked, clipPlaying, playlistTrackStyle, playlistRulerMarks, handleClipPointerDown, handleRemoveClip,
      playlistAddLane, handleAddClip, playlistLaneHeightOf, playlistNotesShown, togglePlaylistLane, startPlaylistResize, clipNoteBars, sequencerZoom, stepSequencerZoom, handleFitSequencerZoom, sequencerSnapEnabled,
      sequencerSubdivision, handleSequencerUndo, handleSequencerRedo,
      sequenceGroupPreviewCount, sequenceGroupChipStyle, sequenceGroupHandleStyle, handleSequenceResizeStart,
      sequenceChipListeners, isSequenceStepDragging, sequenceDragOverSide,
      handlePlayPattern, handlePlaySong, handleSequenceChipClick, handleStop,
      handleToggleLoopPattern, handleToggleLoopSong,
      handleSeekToStep,
      playingPatternId, playingSongId, autoFollowPlayback,
      isSequenceGroupPlaying, patternSequenceColor,
      handlePatternCellClick, handleCellHover, handleCellLeave, startResize,
      activePatternId, setActivePattern, activePattern,
      activeTrackFor, isActiveTrack, setActiveTrack,
      isTrackHidden, handleToggleTrackVisibility, isTrackMuted, explicitlyMutedTrack, handleToggleTrackMute,
      isTrackSoloed, handleToggleTrackSolo,
      patternName, patternOptions, stepsFor,
      prepareAudio, patternCellClasses, patternCellStyle, patternCellTitle, activeTrackNoteTips, noteEndFraction, noteAt,
      volumeBarNotesAt, volumeCellIsContinuation, noteVolumePercent, volumeBarStyleFor, otherTrackVolumeBars, volumeNumberFits,
      noteStartStep,
      handleVolumeBarPointerDown, handleVolumePercentChange, handlePianoRollScroll,
      rulerCellStyle, handleSeekHover, handleSeekHoverLeave,
      instrumentColor, instrumentTextColor,
      soundEffectOptions,
      // CHANNEL_OPTIONS' values are strings ('0'/'1') - a requirement
      // of Blockly's FieldDropdown (see blocks/sound.js, which also feeds
      // this same array to a Blockly block), not of the Music tab's
      // track.channel, which has always been stored as a NUMBER (see
      // emptyTrack/DEFAULT_SONGS in blocks/music.js). Vuetify's v-select
      // matches its :items value against v-model by strict ===, so a
      // numeric track.channel of 0 never matched the string item '0' here
      // - the Channel dropdown showed blank/placeholder even for a
      // perfectly valid, already-set channel 0 (same class of bug as the
      // Sound tab's  Frequency field before its  fix). Number(value)
      // converts back to match what's actually stored.
      // Under DPC+ with its sound chip the choices are the chip's three voices and the TIA's channel.
      channelOptionItems: computed(() => channelOptions().map(([text, value]) => ({text, value: Number(value)}))),
      subdivisionOptionItems: DURATION_SUBDIVISION_OPTIONS.map((n) => ({text: `${n}`, value: n})),
      minPatternSteps: MIN_PATTERN_STEPS,
      maxPatternSteps: MAX_PATTERN_STEPS,
      pianoRollReady, refreshSliceGrid, fillerStyle, pianoRollZoom, stepPianoRollZoom, cellWidthPx, handleFitZoom,
      volumeRowHeight, startVolumeRowResize,
      pianoRollHeight, startPianoRollResize, startPianoRollResizeTop,
      isMusicToolbarScrolled, musicToolbarHeight,
      rollRows, rollPaddingStyle, scrollRollToMiddleC,
      LENGTH_UNITS_PER_STEP, activeTrackTextNotes, plainNoteText, noteTextOpen, noteTextDraft, noteTextInfo, handleCellDoubleClick, handleSaveNoteText, handleSayNoteText, channelItemsFor, shownTrackChannel, isVoiceTrack, handleInstrumentChange, noteTextField, speechCommands, handleInsertNoteCommand,
      isBlackKeyRow, labelRowUnavailable,
      isPatternCollapsed, togglePatternCollapsed, isInstrumentsCollapsed, toggleInstrumentsCollapsed,
      isSequenceCollapsed, toggleSequenceCollapsed,
      trackSoundEffect,
    };
  },
});
</script>
<style scoped>
/* .alpha-notice - see App.vue's shared, unscoped rule. */

.editor-container {
  position: absolute;
  overflow: auto;
  top: 0;
  bottom: 0;
  width: 100%;
}

/* Left/right zeroed too - .song-card is a plain div now (no border/padding
 - see its comment), so this v-card-text's default 16px
   side padding used to stack with the inner v-card-text sections'
   (.music-name-section etc.) default 16px, reading as double-wide
   padding down the left/right edges compared to the rest of the tab. Those
   inner sections' padding is what actually insets the content now. */
.song-list-section {
  /* 8px, not 0 - matches the content inset every other tab's card list
     naturally has (Vuetify's default v-list padding-top, left unoverridden
     on PlayerEditor.vue's .animation-list/DataEditor.vue's .data-list/
     SoundFXEditor.vue's .soundfx-list), on top of .music-toolbar's 4px
     margin-bottom - 4 + 8 = 12px toolbar-to-card-content, matching
     GraphicEditorToolbar.vue's measured gap exactly instead of the
     flat 4px this used to read as (a real reported case: "spacing below
     music toolbar and music cards looks too close, matching spacing from
     graphic editor toolbar and sprite card"... "yes use same padding
     everywhere for consistency"). This section is a plain v-card-text
     (not a v-list, unlike every other tab's card container), so it
     never had that default to rely on - explicit here instead. */
  padding-top: 8px;
  padding-left: 0;
  padding-right: 0;
}

/* Narrow - the options themselves (1/2/4/8/16) are at most 2 characters,
   room for up to 3 is plenty; this used to be a full-width field up top
   with a long label, before moving next to each card's
   zoom control (see .piano-roll-zoom-row). flex-shrink: 0 keeps it from
   being squeezed by .piano-roll-zoom-controls' claim on space (see its
   comment); the deep selectors strip Vuetify's default input
   padding/min-width, which otherwise renders wider than 56px regardless of
   this flex-basis, the same fix DataEditor.vue's .data-value-field uses. */
/* Replaces the select's  floating "Snap" label (removed) - a magnet icon
   reads as "snap" without needing text, and sitting outside the select's
   56px-wide box (rather than Vuetify's built-in prepend-icon, which would
   have squeezed into that same tight box alongside the value) leaves room
   for both. align-items: center on the parent .piano-roll-zoom-row lines
   this up on the same baseline as the reset-zoom button on the row's other
   side. */
.subdivision-controls {
  display: flex;
  align-items: center;
  gap: 4px;
}

/* MDI has no dedicated "magnet-off" glyph (unlike mdi-repeat/mdi-repeat-off,
   which the loop button swaps between) - a diagonal line drawn over the
   plain magnet icon fakes that same "struck through" off-state look
   instead. Sized/positioned to cross the icon itself, not this button's
   whole 26px click-target box. */
.snap-toggle-btn {
  position: relative;
}

.snap-toggle-btn-off::after {
  content: '';
  position: absolute;
  top: 50%;
  left: 50%;
  width: 18px;
  height: 2px;
  background-color: currentColor;
  transform: translate(-50%, -50%) rotate(-45deg);
  pointer-events: none;
}

/* Vuetify's  default (non-outlined) text-field/select style still
   reserves some top padding for where a floating label would normally sit,
   even with single-line - forcing the slot/control down to a 26px min-height
   alone wasn't enough to cancel that out, so the field kept sitting visibly
   lower than its 26px-tall neighbors (the snap toggle button, the
   reset-zoom button). The negative margin-top pulls the whole field's box up to
   compensate directly. */
.subdivision-select {
  flex: 0 0 56px;
  margin-top: -6px;
}

.subdivision-select >>> .v-input__slot {
  padding: 0 4px !important;
  min-height: 26px !important;
}

.subdivision-select >>> .v-input__control {
  min-height: 26px !important;
}

.subdivision-select >>> .v-select__selection {
  margin: 0;
}

/* No card chrome (border/shadow/margin) - this is the single
   editor now, not one card among several needing visual separation from
   its neighbors. position: relative is still needed regardless (not
   decorative) - .music-id-badge inside is absolutely positioned against
   it. */
.song-card {
  position: relative;
  width: 100%;
}

/* .music-id-badge's shared left offset (below) exists to clear the pattern
   card's collapse button, still present there - the song card no
   longer has an equivalent button (there's nothing left to collapse when
   only one song is ever shown at a time), so its badge alone sits closer
   to the edge, matching the toolbar buttons/fields around it. */
/* Matches the Song name field's left edge below it (this v-card-text's
   default 16px padding - unlike the Pattern section's fields, this
   row's padding was never zeroed, see .pattern-section-content's
   comment) - same alignment the Pattern ID badge now gets by just being a
   plain flex sibling name field, with nothing extra reaching in
   from the side to clear. */
.song-card > .music-id-badge {
  left: 16px;
}

.music-id-badge {
  position: absolute;
  top: 12px;
  left: 32px;
  font-size: 0.75rem;
  font-family: monospace;
  opacity: 0.6;
  /* Without an explicit value, this inherits whatever line-height its
     surrounding context happens to resolve to - which isn't the same
     everywhere this badge is used: the song card's badge sits in a
     context that resolves to a tight ~13px, but the pattern card's
     (nested one level deeper) resolves to Vuetify's default ~22px
     instead, visibly pushing the id text down within that taller line
     box even though top: 10px itself was identical in both. A fixed,
     tight value keeps this badge's text position independent of
     wherever it's placed. */
  line-height: 1;
}

/* Same monospace/tight-line-height idea as .music-id-badge just above, but
   lives INSIDE the chip (see the template) rather than floating over/beside
   it. No explicit color here - the chip itself always carries Vuetify's
   "dark" prop (white text), regardless of the chip's actual background
   lightness/darkness (see .sequence-chip's "dark" in the template), so
   this just inherits that same white rather than computing its
   brightness-based color against patternSequenceColor - which looked
   inconsistent (the pattern name and count staying white while the id badge
   independently switched to black) since the two were following different
   rules for text that's supposed to read as one unit. */
.sequence-chip-id-badge {
  display: inline-flex;
  align-items: center;
  font-size: 0.75rem;
  font-family: monospace;
  opacity: 0.75;
  line-height: 1;
  vertical-align: middle;
  margin-right: 4px;
}

/* Export/Import/playback controls row, above the song editor's full-
   width divider - same background/padding as GraphicEditorToolbar.vue's
   .graphic-editor-toolbar (that component itself isn't reused here -
   it's built entirely around a PixelEditor instance's tools, nothing
   this tab has - but the visual treatment is copied so it reads as the
   same kind of toolbar). */
/* Sticks to the top of the tab's scrolling ancestor as everything below it
   scrolls past - same position: sticky pattern as
   GraphicEditorToolbar.vue's .graphic-editor-toolbar. z-index keeps it
   above the scrolled-under song/pattern content (piano roll cells etc.). */
.music-toolbar {
  position: sticky;
  top: 0;
  z-index: 2;
  background-color: #fff;
  /* 4px/4px top/bottom (was 4px/16px) and an explicit margin-top (was
     none) - a real reported case of this tab's toolbar being the
     actual odd one out across the app's toolbars ("space above/below
     sound tab toolbar still isn't consistent with other toolbars... stop
     and play look even farther apart now on the sound tab AND music
     toolbar" - DataEditor.vue's/SoundFXEditor.vue's toolbars had already
     been matched to GraphicEditorToolbar.vue's measured 16px-above/4px-
     below exactly; this one, still at its original 0px-above/16px-bottom-
     padding, was the mismatch being compared against, not the other way
     around).
     margin-top is -10px: close under the intro text while the toolbar is not
     pinned. The intro paragraph's 16px bottom margin collapses with this
     one, so a positive value changes nothing - this negative one pulls the
     toolbar up to a 6px gap (the DIM controls that used to sit above are in
     the toolbar now, and a 16px gap read as too much). */
  padding: 4px 16px;
  margin-top: -10px;
  /* Also removed the plain, always-visible <v-divider> this used to have
     right after it in the template - sandwiched between this toolbar's
     padding-bottom and .song-list-section's zero padding-top, it left
     literally 0px of breathing room on either side of that divider line,
     reading as cramped compared to every other toolbar's clean gap (a
     real reported case: "space above/below music toolbar now looks
     wrong"). An explicit margin-bottom instead, matching
     GraphicEditorToolbar.vue's measured 4px gap below its toolbar - that
     component has no such divider either, relying on the scrolled-state
     border-bottom (.music-toolbar-scrolled, already matched to it) to
     show a line only once actually scrolled, the same way this toolbar
     already does now that the redundant static one is gone. */
  /* Negative: the first thing in the song (its ID) is as far under the line as the sides of the tab are from the edge. */
  margin-bottom: -8px;
  transition: padding 0.15s ease;
  /* For the line inside it (see the Sprites tab's toolbar). */
  --toolbar-bleed: 16px;
}

.music-divider {
  margin: 8px -16px 0;
  max-width: none;
}

/* Same "grows + gains a bottom border once actually scrolled" treatment as
   GraphicEditorToolbar.vue's .graphic-editor-toolbar-scrolled, matched
   exactly (10px/10px). */
.music-toolbar-scrolled {
  border-bottom: 1px solid rgba(0, 0, 0, 0.24);
  padding-top: 10px;
  padding-bottom: 10px;
}

  /* The line at the bottom of the pinned toolbar takes the place of the toolbar's last divider (no double line). */
.music-toolbar-scrolled .music-divider {
  display: none;
}

/* Same "Soft Colors" override as GraphicEditorToolbar.vue's
   .desaturate-app-colors .graphic-editor-toolbar rule. */
.desaturate-app-colors .music-toolbar {
  background-color: #e1e1e1;
}

/* Same 4px gap-based spacing as GraphicEditorToolbar.vue's .get-tools -
   see that component's comment on why gap (not per-button margins) is
   what actually guarantees every icon/divider gap here matches exactly. */
.music-toolbar-row {
  display: flex;
  align-items: center;
  gap: 4px;
  /* As tall as the Sound tab's row (its columns button is 28px), and the first icon in the same place as that tab's. */
  min-height: 28px;
}

/* Zeroes .music-icon-btn-size's margin: 0 1px (needed elsewhere on
   this tab, e.g. track rows, where there's no shared flex gap doing the
   spacing) - left as-is here, it stacked with this row's 4px gap for a
   6px total gap between icons, not the clean 4px GraphicEditorToolbar.vue
   achieves by relying on gap alone with zero button margin. */
.music-toolbar-row >>> .music-icon-btn-size {
  margin: 0;
}

.music-toolbar-divider {
  margin: 0;
}

/* .music-flat-icon-btn's background/shadow/before/rest-hover-color
   rules - see App.vue's shared, unscoped copy (moved there once confirmed
   byte-identical to TitleScreenEditor.vue's .titlescreen-play-btn, see
   that file's comment). border: none kept local rather than folded
   into that shared rule - GraphicEditorToolbar.vue's .get-tools >>>
   .v-btn has it, and this tab's buttons were specifically asked to match
   that toolbar's buttons in every state, but TitleScreenEditor.vue's
   button was never reported as needing it (Vuetify's "icon" v-btn has no
   border by default anyway, so this is a no-op there either way - just
   kept scoped to what was actually asked). */
.music-flat-icon-btn {
  border: none !important;
}

/* Momentary press feedback - a shrink, not a color change, matching
   GraphicEditorToolbar.vue's .get-tools >>> .v-btn:not(.v-btn--disabled):active
   rule exactly (per an explicit request to match that toolbar's buttons in
   every state) - color is reserved for the PERSISTENT "currently on/
   playing" tint below instead, so a one-shot action button (Undo, zoom
   reset, etc.) with no ongoing state to show doesn't read as
   if it just turned "on". :not(.v-btn--disabled), same as Graphic's
   rule - a disabled button shouldn't visibly react to a click it can't
   actually receive in the first place. */
.music-flat-icon-btn:not(.v-btn--disabled):active >>> .v-icon {
  transform: scale(0.82);
}

/* Disabled dimming, matching GraphicEditorToolbar.vue's
   .get-tools >>> .v-btn--disabled .v-icon rule exactly - icon color, not
   button opacity (the shared .player-icon-btn-size-style tabs elsewhere in
   this app use opacity instead - see App.vue's comment - left as-is
   there; only this tab's buttons were asked to match Graphic's specific
   treatment). Needed at all because the rest-color rule just above
   (App.vue's shared .music-flat-icon-btn >>> .v-icon) already forces
   rgba(0,0,0,0.38) with !important, which would otherwise block Vuetify's
   default disabled dimming from ever showing through - a disabled
   button would read as identically clickable to an enabled, unhovered one. */
.music-flat-icon-btn.v-btn--disabled >>> .v-icon {
  color: rgba(0, 0, 0, 0.18) !important;
}

/* "This is currently on/playing" tint for any .music-flat-icon-btn toggle -
   the pattern loop button when looping is on, and the pattern/song Play
   buttons while their playback is active. Same blue as the piano roll's
   playhead/zoom slider (Vuetify's default theme "primary", #1976D2 - no
   custom theme colors are set, see plugins/vuetify.js). Needs the extra
   .music-flat-icon-btn specificity to win over that class's blanket
   !important color rule above - a plain :color="primary" prop on the v-icon
   itself loses to it silently. */
.music-flat-icon-btn.music-icon-btn-active >>> .v-icon {
  color: var(--v-primary-base, #1976d2) !important;
}

/* .music-icon-btn-size's size/icon-font-size rules - see App.vue's
   shared, unscoped copy. */

/* Same plain-inline-SVG dotted marquee icon as GraphicEditorToolbar.vue's
   Rectangle select button (.get-shape-icon/.get-marquee-icon there) -
   duplicated rather than shared across components since GraphicEditorToolbar's
   copy is reached via its >>> deep combinator, not exposed for
   reuse. fill: none + stroke: currentColor is what lets this same button's
   .v-icon color rules just above (rest/hover/active tint) reach a plain SVG
   the same way they reach a real MDI glyph's font colour; width/height
   stand in for font-size, which has no effect on an SVG. !important + the
   same >>> .music-icon-btn-size specificity every other icon-sizing rule in
   this file already uses - confirmed as a real reported bug otherwise
   ("the marquee icon looks too big") - Vuetify's .v-icon.v-icon rule
   sets width/height off ITS font-size with a specificity this plain
   class alone couldn't out-rank. */
.music-icon-btn-size >>> .piano-roll-marquee-icon {
  width: 19px !important;
  height: 19px !important;
  fill: none;
  stroke: currentColor;
  stroke-width: 2.5;
  stroke-linecap: round;
  stroke-linejoin: round;
  stroke-dasharray: 0.1 4.5;
}

/* Matches GraphicEditorToolbar.vue's Undo/Redo spacing/press-feedback
   exactly, per a direct request to align the two. .music-icon-btn-size's
   margin: 0 1px (needed elsewhere - see that class's comment)
   would otherwise stack with .subdivision-controls' 4px gap for an uneven
   6px gap between these two buttons, unlike the graphic toolbar's clean
   4px (gap alone, zero button margin - see GraphicEditorToolbar.vue's
   .get-tools comment). Overrides .music-flat-icon-btn:active's shared blue
   tint (right above) with a scale-down instead - the graphic toolbar's
   one-shot-action press feedback, rather than the "currently on" color this
   tab otherwise reserves for toggles/playback. */
.subdivision-controls >>> .piano-roll-transport-btn {
  margin: 0;
}

.subdivision-controls >>> .piano-roll-transport-btn:active .v-icon {
  color: rgba(0, 0, 0, 0.87) !important;
  transform: scale(0.82);
}

.music-name-field {
  margin-top: 12px;
}

/* This class is shared with plain text fields too (e.g. Song name), which
   have no dropdown icon at all - harmless no-op there. The Pattern name
   field is a v-combobox (editable text AND a dropdown - see
   handlePatternFieldChange), so Vuetify gives it its dropdown arrow
   icon; without this, that icon inherited the field's text-input
   cursor (a text I-beam) instead of a pointer, reading as if clicking the
   arrow wouldn't do anything even though it does open the dropdown. */
.music-name-field >>> .v-input__append-inner {
  cursor: pointer;
}

.music-name-section {
  padding-bottom: 0;
}

/* Extra clearance from the song card's ID badge (absolutely
   positioned so it doesn't take up flow space by itself) sitting above
   this row - on top of .music-name-field's existing 12px margin-top
   (rather than setting padding-top directly, which would override - and
   shrink - this v-card-text's larger Vuetify default padding instead of
   adding to it). The pattern section's equivalent row doesn't need this:
   its
   toolbar was moved down next to the piano roll's zoom controls (see
   .pattern-playback-controls), so nothing sits above it to clear. */
.song-name-row .music-name-field,
.song-name-row .tempo-field {
  /* Was bumped to 20px to also clear a collapse-toggle button that used
     to sit over this same top-left corner (back when every song had its
     card in a list); the song card no longer has one (there's only
     ever one song shown at a time now, nothing left to collapse), so this
     reverts to the smaller value that was already enough to clear just
     the top-right toolbar alone. */
  margin-top: 16px;
}

.music-sequence-section {
  padding-top: 0;
  /* Zeroed (was 6px): the playlist's bottom padding sets the gap down to the pattern sub-card below. */
  padding-bottom: 0;
  /* Pulls this section up closer to the Song name/Tempo row above it -
     that row's v-text-fields reserve space for a hint/error line even
     though hide-details isn't set on them, which read as a bigger gap
     (measured at 22px) than padding-top: 0 alone accounts for. -10 (not
     -12) leaves 2px of breathing room instead of pulling flush against it. */
  margin-top: -10px;
}

/* The pattern sub-section's collapse toggle used to sit absolutely
   positioned over this row's top-left corner, needing enough padding-top
   to clear it - now that it lives in its header row above (see
   .option-section-header, matching TextFontEditor.vue's "Text Minikernel
   Font Editor" section), the only thing left to clear is the top-right
   Delete button, back to this smaller value. */
.pattern-section-content .music-name-section {
  padding-top: 6px;
}

/* flex-wrap lets .pattern-length-tempo-group (tempo-checkbox/Tempo)
   drop to its line under the Pattern name field when both don't fit
   side by side - same "two atomic blocks" pattern as
   .piano-roll-zoom-and-playback/.track-instrument-row (see their
   comments). Also shared by the song card's name row (.song-name-row),
   which only ever has two fields and so rarely needs to wrap at all - this
   doesn't change its normal single-line layout. */
.pattern-name-row {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: 12px;
}

/* Scoped to .pattern-section-content specifically, NOT .pattern-name-row -
   the song card's name row (see the template) carries BOTH .song-name-row
   AND .pattern-name-row (they share layout, just not this spacing), so a
   .pattern-name-row-scoped rule here would win the specificity tie
   against .song-name-row's 16px override above (same specificity,
   later in the file) and wrongly flatten the song row's spacing down to
   this pattern-only value too - confirmed directly as the cause of the
   song row suddenly looking too cramped right after this was added.
   .pattern-section-content only ever wraps the pattern sub-section's row.
   Also covers .steps-field (Length (steps)) now - its base rule below
   sets a flat 12px unconditionally, which left it sitting visibly lower
   than this row's other fields once they were pulled up to 8px here
   without it. */
.pattern-section-content .music-name-field,
.pattern-section-content .tempo-field,
.pattern-section-content .steps-field {
  margin-top: 8px;
}

/* Capped to the same 360px as the Song name field (see
   .song-name-row .music-name-field) instead of growing to fill all
   leftover row space - .pattern-length-tempo-group's margin-left:auto
   below is what now pushes the tempo checkbox/Tempo to the row's right edge
   (in line with the song's Tempo field) instead, while Length (steps) sits
   beside the Pattern name's buttons on the left. */
.pattern-name-row .music-name-field {
  flex: 0 1 360px;
  max-width: 360px;
}

.pattern-length-tempo-group {
  margin-left: auto;
}

/* The song card's .music-sequence-section (which wraps this) has its
   padding-bottom zeroed out (see that class's comment), so this margin is
   the ONLY thing separating the pattern section's bottom edge from the
   song card's bottom edge below it. */
.pattern-section-content {
  margin-bottom: 20px;
}

/* Overrides the flex: 1 1 auto (grow to fill) rule just above - unlike the
   Pattern name field (which shares this row's layout class), the Song name
   field doesn't need to stretch across all the leftover space next to the
   Tempo field/Add/Duplicate buttons; a fixed, shorter width reads better
   for what's usually a short title. Placed after that rule (not merged
   into it) so it wins the same-specificity tie via source order. */
.song-name-row .music-name-field {
  /* Wide when there is room, down to 120px before Tempo has to drop to the next line: the basis is what decides when a flex row wraps. */
  flex: 1 1 120px;
  min-width: 120px;
  /* flex-grow: 0 alone isn't enough to actually cap this - Vuetify's
     .v-input rules set their width, which wins over the flex item's
     basis. max-width is what actually enforces the cap. */
  max-width: 360px;
}

/* No flex-wrap (unlike .pattern-name-row) - tempo-checkbox/
   Tempo always move as one block, matching the "atomic group" pattern used
   elsewhere on this tab. */
.pattern-length-tempo-group {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  flex: 0 0 auto;
}

/* Add/Duplicate/Delete pattern - tight gap (not this row's  12px,
   meant for spacing separate FIELDS apart, not a group of icon buttons
   next to each other) and a margin-top nudge to line these up against
   the combobox's input line/underline rather than Vuetify's default
   icon-button margin, which read as sitting noticeably higher and
   further apart than the field beside them. */
.pattern-actions-row {
  display: flex;
  align-items: center;
  gap: 0;
  flex: 0 0 auto;
  margin-top: 22px;
}

/* The Song name row's fields sit at margin-top: 16px (see
   .song-name-row .music-name-field/.tempo-field above), 8px more than the
   Pattern row's fields (margin-top: 8px, see .pattern-section-content's
   rule) that .pattern-actions-row's flat 22px was tuned against -
   without a matching +8px here, the Song row's Add/Duplicate buttons sat
   noticeably higher than its Song name/Tempo fields' input line. */
.song-name-row .pattern-actions-row {
  margin-top: 30px;
}

.tempo-field {
  flex: 0 0 110px;
  margin-top: 12px;
}

/* Pins Tempo to the row's right edge - the Pattern name field (sharing
   this same row layout) grows to fill the leftover space by itself (see
   .pattern-name-row .music-name-field's flex: 1 1 auto), which already
   pushes Tempo to the end; the Song name field next to it is now a fixed,
   capped width instead (see .song-name-row .music-name-field above), so
   without this Tempo just sat wherever it landed right after the
   Add/Duplicate buttons instead of at the row's far edge. */
.song-name-row .tempo-field {
  margin-left: auto;
}

/* Same margin-top override as SoundFXEditor's .dim-switch -
   Vuetify's selection-control margin-top (meant for stacking below other
   fields) otherwise pushes this out of line with the text field next to it. */
.use-song-tempo-checkbox {
  flex: 0 0 auto;
  margin-top: 20px !important;
  margin-right: -8px;
}

/* Vuetify's default selection-control ripple (a circular hover/focus
   background) removed in favor of the same plain icon-darkening hover as
   the Stop/Play buttons (.music-flat-icon-btn) elsewhere on this card. */
.use-song-tempo-checkbox >>> .v-input--selection-controls__ripple {
  display: none;
}

.use-song-tempo-checkbox:hover >>> .v-icon {
  color: rgba(0, 0, 0, 0.87) !important;
}

.steps-field {
  flex: 0 0 130px;
  margin-top: 12px;
}

/* Matches a Vuetify field's  floated label exactly (e.g. "Editing
   pattern" below) - that's rendered at 16px scaled down by the fixed 0.75
   Vuetify itself applies to a floated label, so 12px is the real equivalent
   here, not a separate scale. */
.music-section-label {
  font-size: 12px;
  color: rgba(0, 0, 0, 0.6);
  margin-bottom: 4px;
  /* Without an explicit value, this inherits the ambient body line-height
     (~1.43x), which reads as noticeably taller than the 12px text itself -
     align-items: center on the row centers that whole taller box, not the
     glyphs within it, leaving the actual text sitting visibly below the
     chevron button beside it (same root cause .music-id-badge's
     line-height: 1 already fixes for that badge). */
  line-height: 1;
}

.instruments-label-row {
  display: flex;
  align-items: center;
  gap: 2px;
}

/* Vuetify keeps a much taller invisible click-target box around even an
   x-small icon button (same issue .piano-roll-zoom-icon-btn's comment
   describes) - .instruments-label-row's align-items: center was
   centering that whole oversized box against the "Instruments" text
   next to it, which visibly reads as the chevron itself sitting too low
   against the text's baseline. A fixed, tight height/width (matching
   this row's 12px label line-height) fixes that the same way
   .piano-roll-zoom-icon-btn does for the zoom row's icon buttons. */
.instruments-collapse-btn {
  margin-left: -4px;
  margin-top: -6px;
  min-width: 0;
  height: 16px !important;
  width: 16px !important;
}

/* Same "same width/height, no shadow" treatment as the other flat icon
   buttons on this tab (.music-flat-icon-btn/.music-icon-btn-size), just a
   step smaller (x-small) to match this row's 12px label text instead
   of dwarfing it. */
.instruments-collapse-btn.v-btn {
  background-color: transparent !important;
  box-shadow: none !important;
}

/* Shown instead of the Instruments list/Add instrument button while that
   section is collapsed (see isInstrumentsCollapsed) - one small chip per
   track, colored the same way each track's note color dot is
   (instrumentColor) so a glance still identifies which instruments this
   pattern uses without expanding it back out. */
.instruments-collapsed-summary {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 10px;
  margin-bottom: 16px;
}

.instruments-collapsed-summary .v-chip {
  cursor: pointer;
}

/* Same white-then-primary double ring as .sequence-chip-playing (see its
   comment on why a single white ring alone isn't visible against this
   tab's white card background) - marks which track clicking a chip here
   last selected as active, mirroring the radio-button highlight the
   expanded Instruments list gives the same track (see isActiveTrack). */
.instrument-summary-chip-active {
  box-shadow: 0 0 0 2px white, 0 0 0 4px var(--v-primary-base, #1976d2);
}

.sequence-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-bottom: 4px;
}

/* The playlist: drawn by the piano roll's classes (its step header, labels, rows with every other one tinted, cells with every other
   column tinted and their lines), so the two grids look the same; only what differs is here: the label column wide enough for the lane names,
   a column a step (or a ruler mark's steps zoomed out, see playlistRulerMarks) with a number every 16 steps when a cell is too narrow for
   one each, the cells going on to the frame's right edge (contain: their width does not widen the row; the song's width is the least), the
   clips on a layer over the cells. Taller lanes (the drag handle under them, or a double-click on a label) show the clips' notes. */
.playlist-scroll {
  overflow-x: auto;
  border: 1px solid rgba(0, 0, 0, 0.24);
  border-radius: 2px;
  user-select: none;
}
.playlist-header,
.playlist-row {
  min-width: 100%;
  width: max-content;
}
.piano-roll-label-spacer.playlist-label-spacer,
.piano-roll-label.playlist-lane-label {
  flex-basis: 84px;
}
.playlist-lane-label {
  white-space: nowrap;
}
.playlist-columns {
  display: flex;
  flex: 1 0 auto;
  contain: inline-size;
  overflow: hidden;
}
.playlist-lane {
  position: relative;
}
.playlist-step-number,
.playlist-cell {
  cursor: default;
}
.playlist-step-number-narrow {
  text-align: left;
  padding-left: 3px;
  overflow: visible;
  white-space: nowrap;
}
/* The playhead (see placeSequencerPlayhead): the piano roll's playhead colour; its segment in the ruler's columns and in each lane, under
   the sticky labels when the lanes scroll. */
.playlist-header .playlist-columns {
  position: relative;
}
.playlist-playhead {
  display: none;
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  width: 2px;
  z-index: 1;
  background-color: rgba(25, 118, 210, 0.85);
  pointer-events: none;
}
.midi-import-info {
  margin: 8px 0;
  font-size: 12px;
  opacity: 0.8;
}
.midi-import-row {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 6px;
}
.midi-import-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.midi-import-count {
  opacity: 0.7;
  font-size: 12px;
}
.midi-import-channel {
  flex: 0 0 110px;
}
.midi-import-instrument {
  flex: 0 0 190px;
}
.midi-import-error {
  margin-top: 8px;
  color: #e53935;
}
.playlist-clips {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
  z-index: 1;
  pointer-events: none;
}
.playlist-clips > .playlist-clip {
  pointer-events: auto;
}
.playlist-clip-note {
  position: absolute;
  border-radius: 1px;
  background-color: rgba(255, 255, 255, 0.85);
  pointer-events: none;
}
/* (The pattern's ID and name in the clip's top left corner, at any lane height.) */
.playlist-clip {
  position: absolute;
  top: 1px;
  bottom: 1px;
  display: flex;
  align-items: flex-start;
  overflow: hidden;
  border-radius: 4px;
  padding: 1px 14px 0 4px;
  line-height: 16px;
  color: #fff;
  font-size: 0.75rem;
  white-space: nowrap;
  cursor: grab;
  user-select: none;
  box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.25);
}
.playlist-clip .sequence-chip-id-badge {
  line-height: 16px;
}
.playlist-clip-playing {
  box-shadow: inset 0 0 0 2px #fff, 0 0 0 2px rgba(0, 0, 0, 0.5);
}
.playlist-clip-blocked {
  opacity: 0.45;
  outline: 2px dashed #f44336;
}
.playlist-clip-name {
  overflow: hidden;
  text-overflow: ellipsis;
}
.playlist-clip-remove {
  position: absolute;
  right: 8px;
  top: 0;
  padding: 0 2px;
  cursor: pointer;
  font-weight: bold;
}
.playlist-clip-resize {
  position: absolute;
  right: 0;
  top: 0;
  bottom: 0;
  width: 6px;
  cursor: ew-resize;
  background: rgba(255, 255, 255, 0.35);
}
/* The Sequencer's toolbar: the Pattern Editor's row (.piano-roll-zoom-row), not kept at the top while the page scrolls as that one is; the
   lane dropdown of Add pattern as wide as its longest name (Ch0 voice 3). */
.sequencer-toolbar {
  position: relative;
}
.playlist-add-lane {
  flex: 0 0 104px;
}

/* "Add instrument"'s gap down to the divider below it. */
.track-section .add-track-button {
  margin-bottom: 8px;
}

.sequence-chip-wrap {
  display: flex;
  align-items: center;
  gap: 0;
  cursor: grab;
}

/* Same reasoning as hooks/drag-reorder.js's  CSS_CLASS_DRAGGING/
   CSS_CLASS_DRAG_OVER (see sequenceChipListeners' comment on why this
   is a separate, hand-rolled drag implementation instead of that shared
   hook) - a left/right border rather than that hook's top border, since
   this list is laid out horizontally (see .sequence-row), not as stacked
   cards. Which side shows (see sequenceDragOverSide/dragOverSideFor)
   reflects which half of THIS chip the pointer is actually over, so the
   highlight always marks where the dragged chip would really land -
   before this one, or after it - instead of always marking "before". */
.sequence-chip-dragging {
  opacity: 0.4;
}

.sequence-chip-drag-over-before {
  border-left: 3px solid var(--v-primary-base, #1976d2);
}

.sequence-chip-drag-over-after {
  border-right: 3px solid var(--v-primary-base, #1976d2);
}

/* A double ring (white, then the app's  primary color) rather than
   swapping the chip's (per-pattern) color, so it reads as "this one's
   playing right now" without fighting/hiding the color that identifies
   WHICH pattern it is - see patternSequenceColor. A single white ring
   alone (this rule's previous version) turned out to be invisible in
   practice: .song-card's background is white/near-white, so a white
   ring around a chip sitting on it had no contrast against the card at
   all, only against the chip's (usually darker/saturated) color -
   confirmed as the reason this looked like it was never implemented, even
   though the class WAS being applied correctly the whole time. The
   primary-color outer ring is what actually shows up against the card;
   the white ring is kept as an inner separator so the two don't blend
   into the chip's color either, on a light or dark chip color alike.
   Applied to the WHOLE wrap (chip + its resize handle together, see
   .sequence-chip-wrap), not just the chip by itself - confirmed directly
   as a real bug otherwise: once the resize handle became a visually fused
   part of the same chip (flush edges, matching height - see
   .sequence-chip-resize-handle), a ring drawn around the chip ALONE
   stopped short of the handle, reading as a highlight that didn't match
   the shape of the control it was supposedly outlining. Rounded to match
   the combined shape's corners (the chip's rounded left end, the
   handle's rounded right end). */
.sequence-chip-wrap-playing {
  border-radius: 12px;
  box-shadow: 0 0 0 2px white, 0 0 0 4px var(--v-primary-base, #1976d2);
}

/* Label stays pinned to the left edge and the close (x) icon to the right
   edge even once the chip is stretched wider than its content (see
   sequenceGroupChipStyle's minWidth, for a chip repeating more than once) -
   Vuetify's .v-chip__content only ever sizes to its content by
   default, so a wider outer chip otherwise left both floating together in
   the middle instead of spreading to the chip's full width. */
.sequence-chip >>> .v-chip__content {
  width: 100%;
  justify-content: space-between;
}

/* No gap between the chip and its  resize handle (see
   .sequence-chip-wrap below) and no rounding on the chip's right
   corners, where the handle sits flush against it - together with the
   handle's matching left corners (0) and matching height, this reads
   as ONE pill-shaped control (chip + handle) rather than two separate
   controls sitting side by side. */
.sequence-chip {
  border-top-right-radius: 0 !important;
  border-bottom-right-radius: 0 !important;
  /* Vuetify's  default right padding leaves noticeable empty space
     between the close (x) icon and the chip's right edge - tightened
     here so it sits closer to that edge, same reasoning as the icon's
     already-tight left-side spacing. Left padding untouched (the text
     label's spacing is unaffected). */
  padding-right: 8px !important;
}

/* A grip fused onto a sequence chip's  right edge (see .sequence-chip
   above) - dragging it repeats the chip's pattern more (or fewer)
   times in a row (see handleSequenceResizeStart), snapped to whole
   repeats. Same height as the chip itself (a "small" v-chip's fixed
   24px) and rounded only by itself outer (right) corners, matching the
   chip's pill shape on that side, so the combined shape reads as one
   continuous capsule. Its background color (see
   sequenceGroupHandleStyle) is a lighter tint of the chip's color, not
   a fixed grey, for the same "part of the same chip" reason. ew-resize
   (not the wrap's grab cursor) signals this is a horizontal resize,
   not a reorder drag, even though both live in the same small area. */
.sequence-chip-resize-handle {
  /* At least as wide as its  12px corner radius (matching the chip's
     left-edge radius - see .sequence-chip) - CSS scales corner radii
     DOWN to fit when they'd otherwise exceed the box's width, so a
     narrower handle wouldn't actually render at the full matching 12px it
     was given, despite the value itself being identical. */
  width: 14px;
  height: 24px;
  border-radius: 0 12px 12px 0;
  cursor: ew-resize;
  flex: 0 0 auto;
}

.sequence-chip-resize-handle:hover {
  filter: brightness(0.92);
}

/* Not a card anymore (see the template's comment on this section) -
   just a plain collapsible region, matching TextFontEditor.vue's "Text
   Minikernel Font Editor" section (.option-section-header/-content). */
/* Only adds click affordance on top of .instruments-label-row's
   layout (also carried on this element - see the template) - the Sequence
   header uses that same class un-clickable-styled (its chevron button
   is the only click target there), but the Pattern header's whole row
   toggles on click, same as this tab's other collapsible sections. */
.option-section-header {
  cursor: pointer;
  user-select: none;
}

.option-section-content {
  padding-left: 4px;
  /* position: relative - not decorative, the Delete button inside is
     absolutely positioned against this. */
  position: relative;
}

/* No left indent for the pattern section specifically (overrides the 4px
   above) - unlike Text Minikernel's single always-narrow glyph grid, this
   section's piano roll/track grid should use the full width available,
   flush with the Sequence chips/Song name row above it rather than sitting
   slightly indented under the collapse arrow. */
.pattern-section-content {
  padding-left: 0;
}

/* Zeroes the inner v-card-text elements' default 16px left/right
   padding - .music-sequence-section (the outer v-card-text this whole
   pattern section sits inside) already provides that same 16px inset once;
   these inner v-card-texts stacking their 16px on top of it left
   Pattern name/Length/Tempo and the Instruments grid/piano roll sitting a
   full 32px in from the edge, visibly further indented than the Sequence
   chips right above them (which sit directly in .music-sequence-section,
   only ever getting that single 16px). */
.pattern-section-content .music-name-section,
.pattern-section-content .track-section {
  padding-left: 0;
  padding-right: 0;
}

/* The Pattern header's ID badge (see the template) - .music-id-badge's
   shared position: absolute/top/left (tuned for sitting inside a card,
   see its comment) doesn't apply in this plain flex header row, and
   this needs its left margin (no button/collapse-arrow clearance to
   rely on here, since the chevron is a normal flex sibling now, not an
   absolutely positioned overlay). */
/* flex-basis: 100% forces this onto its line, above the Pattern name
   field beside it in the same flex-wrap row (see .pattern-name-row), even
   though it's the field's flex sibling, not a separate block ancestor. */
.option-section-pattern-id-badge {
  position: static;
  flex-basis: 100%;
  /* Pulls the Pattern name field below it closer - .pattern-name-row's
     12px gap (needed for its actual side-by-side fields) otherwise left a
     bigger gap under this badge than it needs by itself. */
  margin-bottom: -10px;
}

.track-section {
  padding-top: 0;
  /* Same reserved-hint-space gap as .music-sequence-section's  comment,
     between this section and the Pattern name/Length/Tempo row above it. */
  margin-top: -12px;
}

/* One column per instrument up to minmax's  floor (440px - roughly what
   one .track-instrument-row needs to lay out its radio/swatch/selects/icon
   group without squeezing), auto-filling however many fit the current
   width and wrapping the rest onto new rows - no JS-measured column count
   needed, and grid's gap (not each item's individual margin) keeps
   items from ever butting up against each other in either direction,
   including the last item in a row that doesn't reach a following column. */
.track-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(440px, 1fr));
  gap: 24px 16px;
  /* .music-section-label's  margin-bottom (4px) wasn't enough room for
     the first row's "Instrument" field label - a dense Vuetify select's
     floating label sits right at the top box, so with only 4px
     between them the two labels read as crowded/almost touching instead of
     as two clearly separate rows. */
  margin-top: 12px;
}

/* Enough vertical padding (no divider line) that dense v-selects' floating
   labels - which sit slightly above their box - can't read as
   overlapping the row above/below - handled by .track-grid's row gap
   now that instruments can sit side by side, not just this row's
   top/bottom padding (which would otherwise double up with that gap). */
.track-row {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.add-track-button {
  margin-top: 8px;
  margin-bottom: 12px;
}

/* The plus icon sits a couple pixels low against the button's  text
   baseline otherwise - Vuetify centers a v-icon against the button's full
   line-height box, not the text glyphs' visual baseline. */
.add-track-button .v-icon {
  vertical-align: 4px;
}

/* Matches .track-section .add-track-button's  margin-bottom above it
   (see that rule's comment) - the same 4px gap on both sides of the line. */
.instruments-piano-divider {
  margin-bottom: 4px;
}

/* flex-start (not space-between, its old value from before this row could
   wrap) - space-between computes its gap relative to whichever LINE each
   group ends up on once this row wraps, which put .piano-roll-zoom-controls/
   .pattern-playback-controls in an inconsistent spot (sometimes flush
   right, sometimes not) depending on exactly how much room
   .subdivision-controls left on line 1 - confirmed directly as a real bug,
   traced to .pattern-playback-controls' old margin-left: 8px (fixed
   there instead, see its comment) and .pattern-delete-btn's old
   margin-left: auto (also fixed at its source). space-between itself
   turned out not to be the culprit - it already does the right thing on
   its: pins .subdivision-controls to the left and
   .piano-roll-zoom-and-playback to the right when both fit on one line,
   but falls back to flex-start (left-aligned) for a lone item once that
   group wraps onto its line with nothing left to space "between". */
/* Sticky, same as .music-toolbar above - "top" is bound to that toolbar's
   live-measured height (musicToolbarHeight, see the comment on it in
   setup()) so this stacks directly below it with no gap/overlap as that
   toolbar's height changes between its scrolled/unscrolled padding.
   z-index 1 (not 2, .music-toolbar's) so that toolbar stays visually on
   top at the point where they're both pinned and something else scrolls
   underneath both. Opaque background for the same "scrolled content
   shouldn't show through" reason as every other sticky toolbar here. */
.piano-roll-zoom-row {
  position: sticky;
  z-index: 1;
  background-color: #fff;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 4px 12px;
  padding: 4px 0;
  margin-bottom: 4px;
}

/* Same "Soft Colors" override as .music-toolbar's
   .desaturate-app-colors rule just above. */
.desaturate-app-colors .piano-roll-zoom-row {
  background-color: #e1e1e1;
}

/* Groups the zoom controls with the pattern preview play/stop/loop buttons
   (moved in here from the pattern card's top-right toolbar) so they sit
   immediately next to each other. flex-wrap here lets
   .pattern-playback-controls drop to its line UNDER
   .piano-roll-zoom-controls when both don't fit side by side - but neither
   of those two groups ever splits apart internally (see their
   flex: 0 0 auto, no wrap), so it's always "zoom tools" and
   "playback buttons" wrapping as two whole blocks, never individual icons
   scattering onto separate lines.
   flex: 0 1 auto (flex-grow: 0, NOT 1) + min-width: 0 - this group has to
   be able to SHRINK down to whatever width it lands on (its wrapped
   line, once .subdivision-controls has taken the rest of line 1) before its
   internal flex-wrap has anything to trigger against, but must NOT
   grow past its content's natural width either: flex-grow: 1 let
   .piano-roll-zoom-row's space-between stretch this group's outer box
   to fill the row's full remaining width, while its children (with no
   justify-content: flex-end) stayed put at the group's LEFT
   edge - visually reading as "not right-aligned" even though the group's
   (empty, oversized) box really was flush against the row's right
   edge. flex-grow: 0 keeps this box exactly as wide as its content, so
   space-between has an accurately-sized item to push flush right. */
.piano-roll-zoom-and-playback {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
  flex: 0 1 auto;
  min-width: 0;
}

/* flex-shrink: 0 keeps this group (button/slider/label) at its  natural
   width instead of getting squeezed by .subdivision-select sharing the row
   with it now - confirmed directly as the cause of the slider rendering
   far narrower than its 200px flex-basis once the select moved in. */
.piano-roll-zoom-controls {
  display: flex;
  align-items: center;
  gap: 0;
  flex: 0 0 auto;
}

/* No left margin (used to have one) - a margin here stayed
   attached to this group even when .piano-roll-zoom-and-playback's
   flex-wrap moved it down onto its line under .piano-roll-zoom-controls,
   leaving a stray gap before Export/Import that made the wrapped line
   look NOT left-aligned - confirmed directly as a real bug. The visual
   separation from the zoom icons (a slightly bigger gap than between the
   zoom icons themselves) now comes from .piano-roll-zoom-and-playback's
   gap instead, which only ever applies BETWEEN items on the same line
   (or between wrapped lines), never as leading space before the first item
   of a line. */
.pattern-playback-controls {
  display: flex;
  align-items: center;
}

/* Vuetify's icon buttons keep a 36px+ click target around the icon itself
   even at "small" size, so a plain small gap between them still reads as a
   wide visual gap - shrinking the buttons themselves (same approach as
   .player-icon-btn-size/.text-icon-btn-size elsewhere in the app) pulls the
   reset/zoom-out/zoom-in icons visibly closer to the slider and each other. */
.piano-roll-zoom-icon-btn {
  min-width: 0;
  height: 26px !important;
  width: 26px !important;
  margin: 0;
}

.piano-roll-zoom-slider {
  flex: 0 1 200px;
  min-width: 100px;
  margin: 0 2px;
}

/* flex: 0 0 auto (not the fixed 3.5em box this used to be) - that fixed
   width, combined with right-aligned text, left a wide gap of empty box
   BEFORE the actual digits for any value under 5 characters (e.g. "100%"
   in a box sized for "1600%") between this and the zoom-in button right
   before it, since there's nothing after this label for the fixed width
   to keep aligned against. tabular-nums still keeps digit-for-digit width
   consistent, so this only ever shifts by roughly one character's width
   between the shortest and longest possible readouts (100%-1600%), not
   worth a fixed box to prevent. */
.piano-roll-zoom-label {
  flex: 0 0 auto;
  font-variant-numeric: tabular-nums;
  font-size: 0.85em;
  margin-left: 2px;
  /* Sits between the reset (Fit zoom) and zoom-out buttons (moved there
     per request), not at either end of the row - needs its right-hand
     clearance too, since .piano-roll-zoom-controls' gap: 0 relies on
     each child's margin for spacing, and .piano-roll-zoom-icon-btn
     (zoom-out, right after this) has none. */
  margin-right: 2px;
}

/* flex-end (not center) - the row mixes a 28px radio button with dense
   selects and a 14px swatch, all different heights; bottom-aligning them
   matches each field's text baseline far more consistently than
   centering against each element's full (very different) box height. No
   flex-wrap - the radio button/color dot/Instrument/Channel fields/icon
   buttons all stay together on one row, shrinking (see
   .track-instrument-select's min-width: 0) rather than wrapping apart
   from each other, so the icon buttons never end up looking detached from
   the instrument they belong to. */
.track-instrument-row {
  display: flex;
  align-items: flex-end;
  gap: 4px;
}

/* Show/hide, mute, solo, copy, paste, delete - grouped tighter together
   than the rest of the row (which needs the breathing room for its
   dropdowns), since they're all just small icon actions for this one
   instrument. */
.track-icon-group {
  display: flex;
  flex: 0 0 auto;
  gap: 0;
}

/* Matches this row's  note color in the piano roll below (see
   instrumentColor in the script) - a quick visual legend for which color
   belongs to which instrument. Read-only here - set it via the color picker
   on this instrument's Sound tab card instead. */
.instrument-color-dot {
  flex: 0 0 14px;
  width: 14px;
  height: 14px;
  margin-bottom: 7px;
  border-radius: 2px;
  border: 1px solid rgba(0, 0, 0, 0.2);
}

/* flex-basis dropped from 200px, and no min-width floor at all (0, not
   60px) - this shrinks as far as the pattern card's available width
   needs it to, rather than forcing .track-channel-select right beside it
   to wrap away onto its line. Per request, Instrument/Channel stay on
   one row together even if that means a very narrow Instrument box. */
.track-instrument-select {
  flex: 1 1 80px;
  min-width: 0;
  max-width: 240px;
}

.track-channel-select {
  flex: 0 0 110px;
}


/* Piano-roll: a fixed-width note-name column on the left plus one column per
   step, styled after onlinesequencer.net's grid editor - click a cell to
   place/remove a note, drag a held note's right edge to change its length.

   ONE element (this one) owns both scroll axes, capped to a fixed size, so
   both its scrollbars sit at fixed spots along ITS edges - always in
   view - rather than trailing off after however many rows/steps of content
   (which is what happened when vertical and horizontal scroll were split
   across two nested elements instead). The step header and the row labels
   stay in view while scrolling via position: sticky (top and left
   respectively) instead of living outside the scrollable area, since they
   still need to scroll WITH their axis (a header has to track
   horizontal scroll, just not vertical; a row label has to track vertical
   scroll, just not horizontal).

   The volume row (see .piano-roll-volume-scroll below) is deliberately NOT
   a child of this element any more, despite otherwise wanting to scroll
   horizontally in lockstep with it (see handlePianoRollScroll) - if it
   were still nested in here, this element's native horizontal
   scrollbar would render at the very bottom of EVERYTHING (below the
   volume row too), rather than sitting right above it, right where the
   pitch rows actually end - confirmed directly as a real complaint once
   the volume row was first added inside here. max-height bumped up
   (284px -> 340px) to compensate for the volume row now taking its
   extra space below this, rather than shrinking the pitch-row area to fit
   it in. */
.piano-roll-scroll {
  /* max-height is now set inline (:style, bound to pianoRollHeight) -
     draggable via .piano-roll-height-resize-handle, see
     startPianoRollResize. */
  overflow: auto;
  /* Matches App.vue's darkened .v-sheet--outlined-equivalent card border
     color (see its comment) rather than Vuetify's default
     rgba(0, 0, 0, 0.12) - the piano roll's frame reads better a bit darker
     regardless of the surrounding (now border-less) pattern section. */
  border: 1px solid rgba(0, 0, 0, 0.24);
  border-radius: 2px;
  /* Dragging a Move/Select gesture across the grid otherwise also runs the
     browser's native text-selection drag underneath it, highlighting the
     row labels' note names (and the step ruler's numbers) blue - the
     mousedown-side event.preventDefault() in handleCellMouseDown already
     stops this for drags that start on a cell, but this covers every other
     starting point (e.g. a drag that starts on a label or the ruler) too. */
  user-select: none;
}

/* Groups the (scrollable) pitch-row grid with the (horizontally-mirrored,
   never independently scrolled) volume row right below it - see
   .piano-roll-scroll's comment for why they're siblings, not nested,
   despite visually reading as one continuous piece. */
.piano-roll-wrapper {
  display: flex;
  flex-direction: column;
}

/* overflow: hidden (not auto/scroll) - this never shows its  scrollbar
   or accepts direct dragging; its horizontal scroll position is only ever
   set programmatically, by handlePianoRollScroll mirroring
   .piano-roll-scroll's scrollLeft on every scroll event. */
.piano-roll-volume-scroll {
  overflow: hidden;
  /* Matches .piano-roll-scroll's  darkened border above - these two
     read as one continuous frame, so their shared edges have to match. */
  border: 1px solid rgba(0, 0, 0, 0.24);
  border-top: none;
  border-radius: 0 0 2px 2px;
}

.piano-roll-step-header {
  display: flex;
  position: sticky;
  top: 0;
  z-index: 2;
  background-color: #fff;
}

.piano-roll-label-spacer {
  flex: 0 0 58px;
  position: sticky;
  left: 0;
  z-index: 3;
  background-color: #fff;
}

/* "Soft Colors" (see App.vue's desaturate-app-colors class/comment) -
   matches the darker card tier this ruler/spacer sit on top of once that's
   on, instead of staying the plain white every other surface swaps away
   from. */
.desaturate-app-colors .piano-roll-step-header,
.desaturate-app-colors .piano-roll-label-spacer {
  background-color: #ebebeb;
}

/* flex-basis is set inline (see cellWidthPx), matching .piano-roll-cell's
   width so the header stays aligned with the grid below it. */
.piano-roll-step-number {
  text-align: center;
  font-size: 0.7rem;
  opacity: 0.6;
  cursor: pointer;
  /* Echoes .piano-roll-cell's  step-edge border-left, fainter (0.12 vs
     0.22) so the ruler's step divisions read as a quiet reference
     rather than competing with the piano roll's, more prominent grid -
     see headerSliceGridImage's comment for its slice-line counterpart. */
  border-left: 1px solid rgba(0, 0, 0, 0.12);
}

/* Steps beyond the pattern's current Length - visible so raising Length is
   discoverable, but visibly locked out until then (see the disabled-guard
   by itself @click, which skips seeking there entirely). */
.piano-roll-step-number-disabled {
  opacity: 0.25;
  cursor: default;
}

.piano-roll {
  width: fit-content;
  position: relative;
}

/* Where a click would put (or take away) a note: one box over the rows, not painted in the cells. */
.piano-roll-hover-preview {
  position: absolute;
  z-index: 1;
  display: none;
  pointer-events: none;
}

.piano-roll-row {
  display: flex;
  align-items: stretch;
}

.piano-roll-row:nth-child(odd) {
  background-color: rgba(0, 0, 0, 0.035);
}

.piano-roll-label {
  flex: 0 0 58px;
  z-index: 2;
  /* A row is as tall as its cells (20px, PIANO_ROLL_ROW_HEIGHT_PX): the page's 22px line height made the label, and so the row, 2px taller, and
     that gap under the cells showed as a thick line between the rows. */
  line-height: 20px;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  padding-right: 6px;
  font-family: monospace;
  font-size: 0.7rem;
  opacity: 0.7;
  background-color: rgba(0, 0, 0, 0.04);
  position: sticky;
  left: 0;
}

/* A black key on a real piano (see isBlackKeyRow) - dark background/light
   text, like an actual black key with its note name printed on it,
   instead of the plain light .piano-roll-label above (a white key's
   look). opacity reset to 1 (not the plain label's 0.7) - dimming a
   light color reads as "muted", but dimming this dark one just makes the
   light text harder to read against it for no benefit. */
.piano-roll-label-black-key {
  opacity: 1;
  background-color: #6b6b6b;
  color: #fff;
}

/* Same "not available to the currently active track" treatment as
   .piano-roll-cell-row-unavailable, extended to the row's label too
   (see labelRowUnavailable) - the exact same literal background color
   (not a filter over whatever was already there) so an unavailable row's
   label actually matches its cells' grey instead of landing on some
   other shade - !important to win over .piano-roll-label-black-key's
   dark background when a black-key row is also unavailable. */
/* A key of the MIDI keyboard the instrument cannot play (see flashMidiMiss). */
.piano-roll-label.piano-roll-label-midi-miss,
.dark-mode.v-application .piano-roll-label.piano-roll-label-midi-miss {
  background-color: #e53935 !important;
  color: #fff !important;
}
.midi-record-btn.midi-record-btn-on .v-icon {
  color: #e53935 !important;
}
.piano-roll-label-row-unavailable {
  background-color: rgba(0, 0, 0, 0.18) !important;
  color: initial;
  cursor: not-allowed;
}

/* flex-basis is set inline (see cellWidthPx) - it scales with the piano
   roll's horizontal zoom control, so it can't be a fixed value here. */
/* The words of a note of a voice: drawn from the start of the note, over the cells after it. */
.piano-roll-note-text {
  position: absolute;
  top: 0;
  z-index: 2;
  max-width: 400px;
  padding: 0 3px;
  font-size: 11px;
  line-height: 19px;
  white-space: nowrap;
  color: #fff;
  pointer-events: none;
}

.note-text-commands {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  margin-top: 12px;
}

.note-text-commands-label {
  flex: 0 0 100%;
  font-size: 12px;
  color: rgba(0, 0, 0, 0.6);
}

.note-text-command {
  padding: 0 8px !important;
}

.note-text-info {
  margin-top: 8px;
  font-size: 12px;
  opacity: 0.8;
}

.piano-roll-cell {
  position: relative;
  height: 20px;
  border-left: 1px solid rgba(0, 0, 0, 0.22);
  border-bottom: 1px solid rgba(0, 0, 0, 0.06);
  cursor: pointer;
}

/* The Move tool drags a note rather than placing/erasing one on a plain
   click - a move cursor reads as "drag this" at a glance, the same reason
   PixelEditor.vue's Move tool swaps its cursor this way. */
.piano-roll-cell-move-cursor {
  cursor: move;
}

/* The Select tool drags a marquee box rather than placing/moving/erasing a
   note on a plain click - crosshair reads as "drag to select" the same way
   GraphicEditorToolbar.vue's marquee select tools already do. */
.piano-roll-cell-select-cursor {
  cursor: crosshair;
}

/* Fixed (not absolute) - sized directly off the drag's raw viewport
   clientX/clientY corners (see the template's :style binding), so it
   needs no container-relative offset math at all, unlike every other
   positioned element on this grid (which all measure against the
   scrolling .piano-roll-scroll instead). pointer-events: none so the drag
   this box is PREVIEWING (window-level mousemove/mouseup, not anything on
   the box itself) is never accidentally intercepted by it. */
.piano-roll-marquee-box {
  position: fixed;
  border: 1px solid rgba(33, 150, 243, 0.95);
  background-color: rgba(33, 150, 243, 0.15);
  pointer-events: none;
  z-index: 20;
}

/* A faint alternating tint per step column (odd-numbered steps only - the
   row's first child is .piano-roll-label, so every OTHER .piano-roll-
   cell lands on an even nth-child position), the same "helps you count
   steps at a glance" trick FL Studio's piano roll uses. Note colors
   (backgroundImage, set inline) always paint over this since it's a
   separate property, not competing for the same layer. */
.piano-roll-cell:nth-child(even) {
  background-color: rgba(0, 0, 0, 0.012);
}

/* A cell's tint replaces its row's (they are separate background-color
   declarations, not layers), so the alternate columns on a shaded row carry the
   row's tint plus the column's, and the row bands stay unbroken. */
.piano-roll-row:nth-child(odd) .piano-roll-cell:nth-child(even) {
  background-color: rgba(0, 0, 0, 0.047);
}

/* Precise hover feedback (matching exactly where/how long a click would
   place a note) is drawn as the one hover box over the rows (showHoverPreview)
   instead - a plain whole-cell highlight here would misleadingly suggest a
   click always fills the entire step, even when the current slice snap
   would only fill a fraction of it. */

/* Erases the seam between a held note's  cells so they read as one
   continuous bar instead of separate ticked-off steps. */
.piano-roll-cell-continuation {
  border-left-color: transparent;
}

/* A note belonging to an instrument other than the one currently selected
   for editing (see the radio buttons next to each instrument row) - still
   shown in its color so the whole pattern is visible at once, just
   dimmed and non-interactive since editing it requires selecting that
   instrument first. */
.piano-roll-cell-foreign {
  opacity: 0.55;
  cursor: default;
}

/* A foreign note sitting on a row the active track can't use at all (e.g. a
   tuned-note row while a noise-type instrument is selected) - fully
   desaturated and darkened on top of .piano-roll-cell-foreign's
   dimming, so it reads as clearly "not available to you" (matching
   .piano-roll-cell-disabled's weight for empty cells on that row) instead
   of looking like any other clickable note. !important to win over the
   plain .piano-roll-cell:nth-child step-alternation tint. */
.piano-roll-cell-row-unavailable {
  filter: grayscale(1) brightness(0.5);
  background-color: rgba(0, 0, 0, 0.18) !important;
  cursor: not-allowed;
}

/* !important so this always wins over the plain .piano-roll-cell:nth-child
   step-alternation tint above, regardless of selector specificity. Channel
   conflicts ("blocked") are painted precisely via patternCellStyle's
   gradient layer instead of a class here, since only part of a step can be
   blocked while the rest stays available - see blockedRangesInStep. */
.piano-roll-cell-disabled {
  background-color: rgba(0, 0, 0, 0.18) !important;
  cursor: not-allowed;
}

.piano-roll-cell-disabled:hover {
  background-color: rgba(0, 0, 0, 0.18) !important;
}

/* Steps beyond the pattern's current Length - same darkness as
   .piano-roll-cell-disabled now (both read as "not usable"); it used to be
   darker still, but that extra distinction wasn't obvious enough to be
   worth two different shades. */
.piano-roll-cell-filler {
  /* The step lines of the steps it stands for. */
  background-image: repeating-linear-gradient(to right, var(--filler-line, rgba(0, 0, 0, 0.22)) 0, var(--filler-line, rgba(0, 0, 0, 0.22)) 1px,
    transparent 1px, transparent var(--step-width));
}

.piano-roll-cell-length-disabled {
  background-color: rgba(0, 0, 0, 0.18) !important;
  cursor: not-allowed;
}

.piano-roll-cell-length-disabled:hover {
  background-color: rgba(0, 0, 0, 0.18) !important;
}

/* Only rendered on a held note's  last (rightmost) cell - drag this to
   change that note's length. */
/* left is set inline (see noteEndFraction) - the note's  end position
   within its tip cell, not always the cell's flat right edge, since a
   sub-step-length note (or a multi-step note's partial last step) can end
   partway across it. */
.piano-roll-resize-handle {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 6px;
  cursor: ew-resize;
  background-color: rgba(255, 255, 255, 0.5);
  /* A note ending at (or very near) a step boundary positions this right at
     its cell's right edge, overflowing a few px into the next cell's
     box (see noteEndFraction). Without this, that next cell - a later,
     same-stacking-level sibling - paints and hit-tests over that
     overflowing sliver, so the handle stays visible but stops being
     clickable right after a resize lands a note there. */
  z-index: 2;
}

/* The piano roll's "note properties" strip (currently just Volume,
   see noteVolumePercent/volumeBarStyleFor) - reuses .piano-roll-row/
   .piano-roll-label as-is (same left gutter width/sticky behavior as every
   pitch row above it) so it reads as one more row of the same grid, not a
   separate bolted-on section, satisfying "connected to the bottom of the
   piano roll." A thicker top border marks where the real pitch rows end
   and this starts. */
.piano-roll-volume-row {
  border-top: 2px solid rgba(0, 0, 0, 0.22);
}

/* Top-aligned (the plain .piano-roll-label it otherwise reuses centers
   vertically, which reads fine against a single line of pitch text but
   leaves "Vol" floating oddly next to this row's much taller 64px
   cells). */
.piano-roll-volume-label {
  align-items: flex-start;
  padding-top: 4px;
}

/* Taller than a plain 20px .piano-roll-cell (64px, the floor
   VOLUME_ROW_HEIGHT_MIN also uses) - a bar spanning a 0-100% range needs
   real vertical room to drag precisely; at 20px tall each percentage point
   would be little more than a fraction of a pixel. height is set inline
   now (see volumeRowHeight), draggable via .piano-roll-volume-resize-handle
   below - this is just the floor/starting point every song shares until
   dragged. */
.piano-roll-volume-cell {
  position: relative;
  border-left: 1px solid rgba(0, 0, 0, 0.22);
  border-bottom: 1px solid rgba(0, 0, 0, 0.06);
}

.piano-roll-volume-cell:nth-child(even) {
  background-color: rgba(0, 0, 0, 0.012);
}

/* Drag this to resize the volume row (see startVolumeRowResize) - a plain
   horizontal strip along the row's bottom edge, same "semi-transparent
   white grab strip" language as .piano-roll-resize-handle/
   .piano-roll-volume-handle use for their (differently-oriented) drag
   handles, just full-width and a little taller so it's comfortable to grab
   without needing to land on a single note's handle first. */
.piano-roll-volume-resize-handle {
  height: 8px;
  cursor: ns-resize;
  background-color: rgba(0, 0, 0, 0.06);
  border-top: 1px solid rgba(0, 0, 0, 0.12);
}

.piano-roll-volume-resize-handle:hover {
  background-color: rgba(0, 0, 0, 0.12);
}

/* Drag this to resize the pitch grid above it (see startPianoRollResize) -
   sits directly on the boundary between .piano-roll-scroll and
   .piano-roll-volume-scroll, a separate flex child of .piano-roll-wrapper
   rather than living inside either of those (unlike
   .piano-roll-volume-resize-handle, which is the volume row's LAST
   child - this boundary line belongs to neither side specifically). Same
   visual treatment as that handle for a consistent "this is draggable"
   affordance. */
.piano-roll-height-resize-handle {
  flex: 0 0 auto;
  height: 8px;
  cursor: ns-resize;
  background-color: rgba(0, 0, 0, 0.06);
  border-top: 1px solid rgba(0, 0, 0, 0.12);
  border-bottom: 1px solid rgba(0, 0, 0, 0.12);
}

.piano-roll-height-resize-handle:hover {
  background-color: rgba(0, 0, 0, 0.12);
}

/* A step covered by a note that started in an earlier column (not this
   one) - erases the seam between the two cells' bars so a multi-step
   note's volume bar reads as one continuous shape, matching
   .piano-roll-cell-continuation's identical treatment in the grid above. */
.piano-roll-volume-cell-continuation {
  border-left-color: transparent;
}

/* Anchored to the cell's  bottom (position: absolute, not part of
   normal flow) - height alone (see volumeBarStyleFor's inline style)
   already represents the note's volume as a fraction of the cell's
   full height, growing up from 0 exactly like a level meter. left/width
   are set inline too (see noteStepSpanStyle) - a note that starts or ends
   mid-step only occupies its fraction of this column, not the whole
   thing, same as the note itself in the grid above. */
.piano-roll-volume-bar {
  position: absolute;
  bottom: 0;
}

/* A different track's  note at this same step (see
   otherTrackVolumeBars) - visible so switching the active instrument
   doesn't erase the rest of the pattern's volume shape from this row, but
   dimmed and click-through (matching .piano-roll-cell-foreign's
   treatment of a foreign note up in the grid) since it isn't editable
   from here. */
.piano-roll-volume-bar-ghost {
  opacity: 0.15;
  pointer-events: none;
}

/* Same look/purpose as .piano-roll-resize-handle (a semi-transparent white
   grab strip), just rotated 90 degrees - a horizontal strip along the
   bar's TOP edge instead of a vertical one along a note's right edge,
   since dragging here changes a vertical value (volume) instead of a
   horizontal one (length). */
.piano-roll-volume-handle {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 6px;
  cursor: ns-resize;
  background-color: rgba(255, 255, 255, 0.5);
  z-index: 2;
}

/* Pushed further down from the bar's  top edge (was 1px) so it doesn't
   crowd .piano-roll-volume-handle right above it. Still floats above a
   short/quiet bar rather than being clipped inside it (this whole element
   is taller than a short bar's height, via overflow: visible below,
   the default) - reads fine as a small label near the bar's top, the
   same way a bar chart's value labels usually work.
   A real <input type="number"> now (see handleVolumePercentChange), not a
   plain <span> - typing an exact value here sets the note's volume
   directly instead of only being settable by dragging the bar. Reset back
   to looking like the plain label it replaced: no border/background/
   padding, and the browser's up/down spinner arrows hidden
   (they'd otherwise eat into this already-narrow column and don't fit the
   rest of the piano roll's flat styling). */
.piano-roll-volume-value {
  position: absolute;
  top: 10px;
  left: 0;
  right: 0;
  width: 100%;
  text-align: center;
  /* Matches .piano-roll-label's  note-name text size, so the volume
     number reads as the same "size class" of text as the rest of the
     piano roll. */
  font-size: 0.7rem;
  line-height: 1;
  color: white;
  border: none;
  background: transparent;
  padding: 0;
  -moz-appearance: textfield;
}

.piano-roll-volume-value::-webkit-outer-spin-button,
.piano-roll-volume-value::-webkit-inner-spin-button {
  -webkit-appearance: none;
  margin: 0;
}

.piano-roll-volume-value:focus {
  outline: 1px solid rgba(255, 255, 255, 0.8);
}
</style>
