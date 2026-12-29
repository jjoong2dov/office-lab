# 처음 시작하기 — 빈 우분투에서 로그인 화면까지

확인한 환경: **Ubuntu 24.04** 하나다. 아래 명령은 새 우분투에서 자동으로 그대로 돌려 본다(`.github/workflows/setup.yml`).
윈도우라면 WSL 로 Ubuntu 24.04 를 설치하면 같은 명령을 쓸 수 있다(WSL 설치 단계는 자동 확인에 들어 있지 않다).

> **연습용이다.** 실제 회사 자료를 넣지 않는다. 연습용 DB 를 따로 만들고, 다른 자료가 든 DB 주소를 `.env` 에 적지 않는다.

## 1. 필요한 것 설치

```sh
sudo apt-get update
sudo apt-get install -y git curl ca-certificates postgresql
curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.42.0/install.sh | bash
. "$HOME/.nvm/nvm.sh"
nvm install 24
```

## 2. 연습용 DB 만들기

```sh
sudo service postgresql start
sudo -u postgres createuser --createdb "$(whoami)"
createdb office_lab
```

## 3. 예제 코드 받기

```sh
git clone https://github.com/jjoong2dov/office-lab.git
cd office-lab
npm install
echo "DATABASE_URL=postgres:///office_lab?host=/var/run/postgresql" > .env
echo "PRACTICE_DB=office_lab" >> .env   # 지워도 되는 연습용 DB 의 이름
```

## 4. 가상 자료를 넣고 켜기

```sh
npm run db:reset     # 주의: .env 에 적힌 DB 의 내용을 모두 지우고 가상 자료로 다시 만든다
npm start
```

브라우저에서 http://127.0.0.1:3000 을 열고 아이디 `lee`, 비밀번호 `pass1234` 로 로그인한다.
이 계정과 비밀번호는 누구나 아는 연습용이다. 인터넷에 공개된 서버에 이대로 올리지 않는다.

끌 때는 `npm start` 를 실행한 창에서 Ctrl+C 를 누른다.

## 5. Claude Code 로 한 편 만들어 보기

Claude Code 를 설치한다. 무료 요금제에는 들어 있지 않아서 유료 요금제나 API 계정이 필요하다(2026년 12월 확인).
설치와 로그인이 달라졌을 수 있으니 [공식 안내](https://code.claude.com/docs)를 먼저 본다.

```sh
curl -fsSL https://claude.ai/install.sh | bash
```

예제의 시작 상태로 바꾸고 폴더 안에서 연다.

켜 둔 예제가 있으면 먼저 Ctrl+C 로 끈다.

```sh
git checkout ep01-start      # 만들고 싶은 편의 시작 상태
npm install && npm run db:reset
claude                       # 반드시 office-lab 폴더 안에서 연다
```

Claude Code 에 이렇게 쓴다: `@prompts/ep01.md 를 읽고 그대로 만들어 줘. 끝나면 npm run check 로 확인해 줘.`
`npm run check` 도 `.env` 에 적힌 DB 의 내용을 지우고 다시 만든다. 연습용 DB 만 연결한다. (최신 코드는 DB 이름이 `.env` 의 `PRACTICE_DB` 와 다르면 멈춘다. 앞 편의 태그에는 이 장치가 없다.)

파일을 고치거나 명령을 실행하기 전에 허락을 묻는다. 무엇을 하려는지 읽고, 이 폴더 안의 파일과 `npm run ...` 인지 확인한 뒤 허락한다.

## 막힐 때

| 보이는 것 | 할 일 |
|---|---|
| `connection refused`, `ENOENT ... .s.PGSQL` | DB 가 꺼져 있다. `sudo service postgresql start` |
| `role "..." does not exist` | 2번의 `createuser` 를 했는지 본다 |
| `EADDRINUSE` | 3000번을 다른 프로그램이 쓴다. `.env` 에 `PORT=3001` 을 더한다 |
| 편을 바꿀 때 `Your local changes ... would be overwritten` | 앞 편에서 AI 가 고친 파일이 남아 있다. 남길 것이 없으면 `git stash -u` 로 치워 두고 다시 `git checkout` 한다 |
| `node: command not found` | 새 창을 열거나 `. "$HOME/.nvm/nvm.sh"` |
