'use strict';

// The colors of the Atari 7800 (NTSC) by color byte, as "rrggbb": the ProSystem palette, the one the js7800 emulator (public/js7800)
// starts with (the Emulator settings' Palette can show it in another; the editors keep these).
export const NTSC_7800_COLORS = [
  '000000', '252525', '343434', '4f4f4f', '5b5b5b', '696969', '7b7b7b', '8a8a8a', 'a7a7a7', 'b9b9b9', 'c5c5c5', 'd0d0d0', 'd7d7d7', 'e1e1e1', 'f4f4f4', 'ffffff',
  '4c3200', '623a00', '7b4a00', '9a6000', 'b57400', 'cc8500', 'e79e08', 'f7af10', 'ffc318', 'ffd020', 'ffd828', 'ffdf30', 'ffe63b', 'fff440', 'fffa4b', 'ffff50',
  '992500', 'aa2500', 'b42500', 'd33000', 'dd4802', 'e25009', 'f46700', 'f47510', 'ff9e10', 'ffac20', 'ffba3a', 'ffbf50', 'ffc66d', 'ffd580', 'ffe490', 'ffe699',
  '980c0c', '990c0c', 'c21300', 'd31300', 'e23500', 'e34000', 'e44020', 'e55230', 'fd7854', 'ff8a6a', 'ff987c', 'ffa48b', 'ffb39e', 'ffc2b2', 'ffd0ba', 'ffd7c0',
  '990000', 'a90000', 'c20400', 'd30400', 'da0400', 'db0800', 'e42020', 'f64040', 'fb7070', 'fb7e7e', 'fb8f8f', 'ff9f9f', 'ffabab', 'ffb9b9', 'ffc9c9', 'ffcfcf',
  '7e0050', '800050', '80005f', '950b74', 'aa2288', 'bb2f9a', 'ce3fad', 'd75ab6', 'e467c3', 'ef72ce', 'fb7eda', 'ff8de1', 'ff9de5', 'ffa5e7', 'ffafea', 'ffb8ec',
  '48006c', '5c0488', '650d90', '7b23a7', '933bbf', '9d45c9', 'a74fd3', 'b25ade', 'bd65e9', 'c56df1', 'ce76fa', 'd583ff', 'da90ff', 'de9cff', 'e2a9ff', 'e6b6ff',
  '1b0070', '221b8d', '3730a2', '4841b3', '5952c4', '635cce', '6f68da', '7d76e8', '8780f8', '938cff', '9d97ff', 'a8a3ff', 'b3afff', 'bcb8ff', 'c4c1ff', 'dad1ff',
  '000d7f', '0012a7', '0018c0', '0a2bd1', '1b4ae3', '2f58f0', '3768ff', '4979ff', '5b85ff', '6d96ff', '7fa3ff', '8cadff', '96b4ff', 'a8c0ff', 'b7cbff', 'c6d6ff',
  '00295a', '003876', '004892', '005cac', '0071c6', '0086d0', '0a9bdf', '1aa8ec', '2bb6ff', '3fc2ff', '45cbff', '59d3ff', '7fdaff', '8fdeff', 'a0e2ff', 'b0ebff',
  '003839', '003c48', '003d5b', '02667f', '037383', '009caa', '00a1bb', '01a4cc', '03bbff', '05dae2', '18e5ff', '34eaff', '49efff', '66f2ff', '84f4ff', '9ef9ff',
  '004a00', '005d00', '007000', '008b00', '00a900', '00bb05', '00bd00', '02d005', '1ad540', '5af177', '82efa7', '84edd1', '89ffed', '7dffff', '93ffff', '9bffff',
  '224a03', '275304', '306405', '3c770c', '458c11', '5aa513', '1bd209', '1fdd00', '3dcd2d', '3dcd30', '58cc40', '60d350', 'a2ec55', 'b3f24a', 'bbf65d', 'c4f870',
  '2e3f0c', '364a0f', '405615', '465f17', '57771a', '65851c', '74931d', '8fa525', 'adb72c', 'bcc730', 'c9d533', 'd4e03b', 'e0ec42', 'eaf645', 'f0fd47', 'f4ff6f',
  '552400', '5a2c00', '6c3b00', '794b00', 'b97500', 'bb8500', 'c1a120', 'd0b02f', 'debe3f', 'e6c645', 'edcd57', 'f5db62', 'fbe569', 'fcee6f', 'fdf377', 'fdf37f',
  '5c2700', '5c2f00', '713b00', '7b4800', 'b96820', 'bb7220', 'c58629', 'd79633', 'e6a440', 'f4b14b', 'fdc158', 'ffcc55', 'ffd461', 'ffdd69', 'ffe679', 'ffea98',
];
