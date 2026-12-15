<template>
  <!-- A 7800 background map: its tiles drawn in a grid (see utils/tiles-7800.js). Click or drag paints the tile given (0 erases);
       Alt+click or a right click picks the tile under the pointer. The cell under the pointer shows the tile a click puts there, boxed
       (as the 2600 Playfield tab's Stamp shows its tile), on a canvas over the map. -->
  <div class="tile-map-canvas-wrap" :style="{width: `${map.width * cellWidth}px`}">
    <canvas
      ref="canvas"
      class="tile-map-canvas"
      :width="map.width * cellWidth"
      :height="map.height * cellHeight"
      @mousedown="handleDown"
      @mousemove="handleMove"
      @mouseleave="handleLeave"
      @contextmenu.prevent
    />
    <canvas
      ref="overlay"
      class="tile-map-overlay"
      :width="map.width * cellWidth"
      :height="map.height * cellHeight"
    />
  </div>
</template>

<script>
import {defineComponent, onBeforeUnmount, onMounted, ref, watch} from '@vue/composition-api';

export default defineComponent({
  name: 'TileMapCanvas',
  props: {
    // {width, height, cells: rows of tile ids, 0 for none}.
    map: {type: Object, required: true},
    // The tiles' pictures: {tile id: rows of CSS colors, null for see-through}.
    tileColors: {type: Object, required: true},
    // A cell's size on screen, in CSS pixels.
    cellWidth: {type: Number, default: 32},
    cellHeight: {type: Number, default: 32},
    // The tile a click paints.
    paintTile: {type: Number, default: 1},
    // The view of the screen drawn over the map (20 tiles across from the left), or none.
    screenWidth: {type: Number, default: 0},
    screenHeight: {type: Number, default: 0},
    showGrid: {type: Boolean, default: true},
  },
  emits: ['paint', 'pick', 'stroke-end'],
  setup(props, {emit}) {
    const canvas = ref(null);
    const overlay = ref(null);
    let painting = false;
    // The cell under the pointer, or null.
    let hover = null;

    const draw = () => {
      const el = canvas.value;
      if (!el) return;
      const ctx = el.getContext('2d');
      const {width, height, cells} = props.map;
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, el.width, el.height);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const picture = props.tileColors[(cells[y] || [])[x]];
          if (!picture) continue;
          const rows = picture.length;
          const columns = Math.max(1, ...picture.map((row) => row.length));
          const pw = props.cellWidth / columns;
          const ph = props.cellHeight / rows;
          picture.forEach((row, py) => row.forEach((css, px) => {
            if (!css) return;
            ctx.fillStyle = css;
            ctx.fillRect(Math.floor(x * props.cellWidth + px * pw), Math.floor(y * props.cellHeight + py * ph), Math.ceil(pw), Math.ceil(ph));
          }));
        }
      }
      if (props.showGrid) {
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.15)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let x = 1; x < width; x++) {
          ctx.moveTo(x * props.cellWidth + 0.5, 0);
          ctx.lineTo(x * props.cellWidth + 0.5, el.height);
        }
        for (let y = 1; y < height; y++) {
          ctx.moveTo(0, y * props.cellHeight + 0.5);
          ctx.lineTo(el.width, y * props.cellHeight + 0.5);
        }
        ctx.stroke();
      }
      // (The part of the map the screen shows at the start, when the map is larger.)
      if (props.screenWidth && (props.screenWidth < width || props.screenHeight < height)) {
        ctx.strokeStyle = 'rgba(255, 214, 0, 0.9)';
        ctx.lineWidth = 2;
        ctx.strokeRect(1, 1, props.screenWidth * props.cellWidth - 2, Math.min(height, props.screenHeight) * props.cellHeight - 2);
      }
    };

    // The tile a click would put in the cell under the pointer: its picture there (the Empty tile's cell dark), with a box round it.
    const drawHover = () => {
      const el = overlay.value;
      if (!el) return;
      const ctx = el.getContext('2d');
      ctx.clearRect(0, 0, el.width, el.height);
      if (!hover) return;
      const left = hover.x * props.cellWidth;
      const top = hover.y * props.cellHeight;
      ctx.fillStyle = 'rgba(0, 0, 0, 0.6)';
      ctx.fillRect(left, top, props.cellWidth, props.cellHeight);
      const picture = props.tileColors[props.paintTile];
      if (picture) {
        const columns = Math.max(1, ...picture.map((row) => row.length));
        const pw = props.cellWidth / columns;
        const ph = props.cellHeight / Math.max(1, picture.length);
        picture.forEach((row, py) => row.forEach((css, px) => {
          if (!css) return;
          ctx.fillStyle = css;
          ctx.fillRect(Math.floor(left + px * pw), Math.floor(top + py * ph), Math.ceil(pw), Math.ceil(ph));
        }));
      }
      // (A black line round a white one, so the box shows on a light tile as on a dark one.)
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.9)';
      ctx.strokeRect(left + 0.5, top + 0.5, props.cellWidth - 1, props.cellHeight - 1);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)';
      ctx.strokeRect(left + 1.5, top + 1.5, props.cellWidth - 3, props.cellHeight - 3);
    };
    const setHover = (cell) => {
      if ((cell && hover && cell.x === hover.x && cell.y === hover.y) || (!cell && !hover)) return;
      hover = cell;
      drawHover();
    };

    const cellAt = (event) => {
      const rect = canvas.value.getBoundingClientRect();
      const x = Math.floor((event.clientX - rect.left) / (rect.width / props.map.width));
      const y = Math.floor((event.clientY - rect.top) / (rect.height / props.map.height));
      return x >= 0 && y >= 0 && x < props.map.width && y < props.map.height ? {x, y} : null;
    };

    const handleDown = (event) => {
      const cell = cellAt(event);
      if (!cell) return;
      if (event.button === 2 || event.altKey) {
        emit('pick', cell);
        return;
      }
      if (event.button !== 0) return;
      painting = true;
      emit('paint', cell);
    };
    const handleMove = (event) => {
      const cell = cellAt(event);
      setHover(cell);
      if (painting && cell) emit('paint', cell);
    };
    const handleLeave = () => {
      setHover(null);
      handleUp();
    };
    const handleUp = () => {
      if (!painting) return;
      painting = false;
      emit('stroke-end');
    };

    onMounted(() => {
      window.addEventListener('mouseup', handleUp);
      draw();
    });
    onBeforeUnmount(() => window.removeEventListener('mouseup', handleUp));
    watch(() => [props.map, props.tileColors, props.cellWidth, props.cellHeight, props.showGrid, props.screenWidth, props.screenHeight],
        () => setTimeout(draw, 0), {deep: true});
    // (A new tile picked, or new pictures or sizes: the cell under the pointer shows it.)
    watch(() => [props.paintTile, props.tileColors, props.cellWidth, props.cellHeight], () => setTimeout(drawHover, 0));

    return {canvas, overlay, handleDown, handleMove, handleUp, handleLeave, draw};
  },
});
</script>

<style scoped>
.tile-map-canvas-wrap {
  position: relative;
  max-width: 100%;
  overflow-x: auto;
}

.tile-map-canvas {
  display: block;
  cursor: crosshair;
  image-rendering: pixelated;
}

.tile-map-overlay {
  position: absolute;
  top: 0;
  left: 0;
  pointer-events: none;
}
</style>
