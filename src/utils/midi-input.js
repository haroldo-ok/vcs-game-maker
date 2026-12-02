// Notes from MIDI keyboards through the Web MIDI API (the Music tab's piano roll). Every input connected is listened to, also one plugged in
// after the start; the channel is not looked at.

export const midiSupported = () => typeof navigator !== 'undefined' && typeof navigator.requestMIDIAccess === 'function';

const NOTE_OFF = 0x80;
const NOTE_ON = 0x90;

/**
 * Starts listening to every MIDI input.
 * @param {{onNoteOn: function(number, number), onNoteOff: function(number), onInputsChange: function(number)}} handlers The note number
 *     (0 to 127) and velocity (1 to 127) of a key pressed, the note number of a key let go (also a note on of velocity 0), and the number of
 *     inputs connected, on the start and whenever one comes or goes.
 * @return {!Promise<function()>} A function that stops listening. Rejects when the browser has no Web MIDI or access is refused.
 */
export const startMidiInput = async ({onNoteOn, onNoteOff, onInputsChange}) => {
  if (!midiSupported()) throw new Error('This browser has no Web MIDI.');
  const access = await navigator.requestMIDIAccess({sysex: false});
  const handleMessage = (event) => {
    const [status, note, velocity] = event.data || [];
    const kind = status & 0xF0;
    if (kind === NOTE_ON && velocity > 0) onNoteOn(note, velocity);
    else if (kind === NOTE_OFF || kind === NOTE_ON) onNoteOff(note);
  };
  const attach = () => {
    let count = 0;
    access.inputs.forEach((input) => {
      input.onmidimessage = handleMessage;
      count++;
    });
    if (onInputsChange) onInputsChange(count);
  };
  attach();
  access.onstatechange = attach;
  return () => {
    access.onstatechange = null;
    access.inputs.forEach((input) => {
      if (input.onmidimessage === handleMessage) input.onmidimessage = null;
    });
  };
};
