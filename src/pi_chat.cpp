#include "pi_chat.h"

#include <logonomic_cli_addon/ids.h>
#include <logonomic_cli_addon/package_source.h>
#include <logonomic_cli_addon/session_chat_native_bridge.h>

#include <algorithm>
#include <cstdlib>
#include <string>
#include <utility>

namespace logonomic::pi {
namespace addon = cli_addon;

void prepare_chat(addon::Launch_patch& patch, const std::vector<std::string>& declared_assets)
{
    for (const auto* asset : {"assets/native_chat.mjs", "assets/session_chat_native_endpoint.mjs"}) {
        if (std::find(declared_assets.begin(), declared_assets.end(), asset) == declared_assets.end()) {
            patch.session_chat = addon::Session_chat_preparation{false, addon::Json_value::object(), "pi_chat_assets_unavailable"};
            return;
        }
    }
    const auto* scratch = std::getenv("LOGONOMIC_ADDON_SCRATCH_DIR");
    if (!scratch || !addon::path_from_utf8(scratch).is_absolute()) {
        patch.session_chat = addon::Session_chat_preparation{false, addon::Json_value::object(), "pi_chat_scratch_unavailable"};
        return;
    }
    const auto file = addon::path_from_utf8(scratch) / ("pi-chat-" + addon::random_nonce_hex() + ".json");
    auto binding = addon::Json_value::object();
    binding.set("registration_file", addon::Json_value(addon::path_to_utf8(file)));
    patch.session_chat = addon::Session_chat_preparation{true, std::move(binding), {}};
    patch.set.emplace_back("VNM_PI_CHAT_REGISTRATION", addon::path_to_utf8(file));
}

void handle_chat(addon::Invocation_context& context)
{
    static addon::Session_chat_native_bridge bridge(addon::session_chat_registration_file);
    bridge.handle(context);
}

} // namespace logonomic::pi
