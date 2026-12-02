<template>
  <span v-if="label" class="graphic-bytes" :title="label.title">{{ label.text }}</span>
</template>
<script>
// The ROM bytes of a graphic, put right of its "ID:N" badge on the Sprites, Playfield and Title tabs: what the last build measured while the
// graphic is as it was then, else the estimate worked out from the picture (see utils/graphic-bytes.js).
import {computed} from '@vue/composition-api';
import {useConfigurationStorage} from '../hooks/project';
import {graphicBytesLabel} from '../utils/graphic-bytes';

export default {
  name: 'GraphicBytes',
  props: {
    // What the last build measured for the graphic ({bytes, fingerprint}), or nothing.
    measured: {type: Object, default: null},
    // The graphic as it is now (an animation, a background, a title card).
    graphic: {type: Object, required: true},
    // The bytes worked out from the picture (null: none for this kind of graphic).
    estimate: {type: Number, default: null},
  },
  setup(props) {
    const configurationStorage = useConfigurationStorage();
    const label = computed(() => graphicBytesLabel(props.measured, props.graphic, configurationStorage.value || {}, props.estimate));
    return {label};
  },
};
</script>
<style scoped>
.graphic-bytes {
  margin-left: 0.75em;
}
</style>
