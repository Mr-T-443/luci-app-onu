include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-onu
PKG_VERSION:=1.0.0
PKG_RELEASE:=4
PKG_LICENSE:=GPL-2.0-or-later

include $(INCLUDE_DIR)/package.mk

define Package/onud
  SECTION:=net
  CATEGORY:=Network
  TITLE:=Zero-broker UDP+JSONL telemetry, clock sync and management daemon for SFP ONU sticks
  DEPENDS:=
endef

define Package/onud/conffiles
/etc/config/onu
endef

define Package/luci-app-onu
  SECTION:=luci
  CATEGORY:=LuCI
  SUBMENU:=3. Applications
  TITLE:=LuCI interface for SFP ONU telemetry and remote management
  DEPENDS:=+onud +rpcd +rpcd-mod-ucode +luci-base
  PKGARCH:=all
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)
	$(CP) $(CURDIR)/../src/* $(PKG_BUILD_DIR)/
endef

define Build/Compile
	$(TARGET_CC) $(TARGET_CFLAGS) -std=c11 -O2 -flto=auto -ftree-vectorize -Wall -Wextra -Werror \
		-ffunction-sections -fdata-sections \
		$(PKG_BUILD_DIR)/main.c \
		$(PKG_BUILD_DIR)/ring.c \
		$(PKG_BUILD_DIR)/proto.c \
		$(PKG_BUILD_DIR)/ipc.c \
		$(PKG_BUILD_DIR)/sfp.c \
		$(TARGET_LDFLAGS) -flto=auto -Wl,--gc-sections \
		-o $(PKG_BUILD_DIR)/onud
endef

define Package/onud/install
	$(INSTALL_DIR) $(1)/usr/sbin $(1)/etc/config $(1)/etc/init.d
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/onud $(1)/usr/sbin/onud
	$(INSTALL_CONF) $(CURDIR)/../root/etc/config/onu $(1)/etc/config/onu
	$(INSTALL_BIN) $(CURDIR)/../root/etc/init.d/onud $(1)/etc/init.d/onud
endef

define Package/luci-app-onu/install
	$(INSTALL_DIR) $(1)/usr/share/rpcd/ucode $(1)/usr/share/rpcd/acl.d $(1)/usr/share/luci/menu.d
	$(INSTALL_DIR) $(1)/www/luci-static/resources/view/status/onu $(1)/www/luci-static/resources/view/status/include
	$(INSTALL_DATA) $(CURDIR)/../root/usr/share/rpcd/ucode/luci.onu $(1)/usr/share/rpcd/ucode/luci.onu
	$(INSTALL_DATA) $(CURDIR)/../root/usr/share/rpcd/acl.d/luci-app-onu.json $(1)/usr/share/rpcd/acl.d/luci-app-onu.json
	$(INSTALL_DATA) $(CURDIR)/../root/usr/share/luci/menu.d/luci-app-onu.json $(1)/usr/share/luci/menu.d/luci-app-onu.json
	$(INSTALL_DATA) $(CURDIR)/../htdocs/luci-static/resources/view/status/onu/dashboard.js $(1)/www/luci-static/resources/view/status/onu/dashboard.js
	$(INSTALL_DATA) $(CURDIR)/../htdocs/luci-static/resources/view/status/onu/onu.css $(1)/www/luci-static/resources/view/status/onu/onu.css
	$(INSTALL_DATA) $(CURDIR)/../htdocs/luci-static/resources/view/status/onu/config.js $(1)/www/luci-static/resources/view/status/onu/config.js
	$(INSTALL_DATA) $(CURDIR)/../htdocs/luci-static/resources/view/status/include/25_onu.js $(1)/www/luci-static/resources/view/status/include/25_onu.js
endef

define Package/luci-app-onu/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
rm -f /tmp/luci-indexcache* /tmp/luci-modulecache/* 2>/dev/null || true
/etc/init.d/rpcd reload 2>/dev/null || true
exit 0
endef

$(eval $(call BuildPackage,onud))
$(eval $(call BuildPackage,luci-app-onu))
