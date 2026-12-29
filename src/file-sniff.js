// 영수증으로 받는 파일의 종류를 파일 앞부분으로 확인한다. 이름과 브라우저가 보낸 종류는 보지 않는다.
// 앞부분이 맞다고 안전한 파일이라는 뜻은 아니다. 그 뒤의 내용은 읽지 않는다.
const SIGNATURES = [
  ['image/jpeg', Buffer.from([0xff, 0xd8, 0xff])],
  ['image/png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
  ['application/pdf', Buffer.from('%PDF-')],
];

// 'image/jpeg' | 'image/png' | 'application/pdf' | null
export function sniffReceipt(buffer) {
  return SIGNATURES.find(([, head]) => buffer.subarray(0, head.length).equals(head))?.[0] ?? null;
}
