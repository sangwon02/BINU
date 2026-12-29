import {
  beginEpochMediaPicker,
  hasEpochMediaPicker,
} from '@/features/chats/epoch/epoch-media-picker-lease';

it('holds the picker exemption only while a picker is active', () => {
  const releaseOne = beginEpochMediaPicker();
  const releaseTwo = beginEpochMediaPicker();
  expect(hasEpochMediaPicker()).toBe(true);
  releaseOne();
  expect(hasEpochMediaPicker()).toBe(true);
  releaseOne();
  releaseTwo();
  expect(hasEpochMediaPicker()).toBe(false);
});
