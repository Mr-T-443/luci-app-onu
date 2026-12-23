CC ?= gcc
CFLAGS ?= -std=c11 -O2 -ftree-vectorize -Wall -Wextra -Werror -ffunction-sections -fdata-sections
LDFLAGS ?= -Wl,--gc-sections
SRCS := src/main.c src/ring.c src/proto.c src/ipc.c src/sfp.c

.PHONY: all san test audit clean

all: onud

onud: $(SRCS) src/onud.h
	$(CC) $(CFLAGS) $(SRCS) $(LDFLAGS) -o $@

san: $(SRCS) src/onud.h
	$(CC) -std=c11 -O1 -g -Wall -Wextra -Werror -fsanitize=address,undefined -fno-omit-frame-pointer $(SRCS) -o onud-san

test: san all
	sh -n root/etc/init.d/onud
	python3 -m json.tool root/usr/share/rpcd/acl.d/luci-app-onu.json >/dev/null
	python3 -m json.tool root/usr/share/luci/menu.d/luci-app-onu.json >/dev/null
	python3 tests/test-onud.py ./onud-san
	python3 tests/test-onud.py ./onud
	node --check htdocs/luci-static/resources/view/status/onu/dashboard.js
	node --check htdocs/luci-static/resources/view/status/onu/config.js
	node --check htdocs/luci-static/resources/view/status/include/25_onu.js
	python3 tests/test-fxs-parse.py
	node tests/test-views.cjs

audit: test
	@if command -v actionlint >/dev/null 2>&1; then actionlint; fi
	@if command -v cppcheck >/dev/null 2>&1; then cppcheck --enable=warning,performance,portability --error-exitcode=1 src/; fi
	@if command -v lizard >/dev/null 2>&1; then lizard -C 10 src/*.c htdocs/luci-static/resources/view/status/onu/*.js htdocs/luci-static/resources/view/status/include/*.js; fi

clean:
	rm -f onud onud-san
