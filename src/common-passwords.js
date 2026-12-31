// 자주 쓰는 비밀번호. 새로 정할 때 받지 않는다. 모두 소문자로 적고, 견줄 때 대소문자를 가리지 않는다.
// 10자보다 짧은 것은 길이에서 이미 걸리므로 넣지 않았다. 실제로 쓸 때는 훨씬 긴 목록이 필요하다.
export const COMMON_PASSWORDS = new Set([
  '1234567890', '0123456789', '0987654321', '9876543210', '12345678910', '1234512345', '1122334455', '1111111111', '0000000000',
  '123456789a', 'a123456789', 'abcd123456', 'abc1234567', 'abcdefghij', 'aaaaaaaaaa',
  '1q2w3e4r5t', '1q2w3e4r5t6y', 'q1w2e3r4t5', '1qaz2wsx3edc', 'qwertyuiop', 'qwerty1234', 'qwerty12345', 'qwer123456', 'asdfghjkl;',
  'password12', 'password123', 'password1234', 'passw0rd123', 'iloveyou123', 'welcome123', 'admin12345', 'administrator',
  'dkssudgktpdy', 'qlalfqjsgh',   // '안녕하세요', '비밀번호' 를 영문 자판으로 친 것
]);
