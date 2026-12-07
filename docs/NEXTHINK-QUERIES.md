# Nexthink device NQL API queries

These queries were created on 2 Dec 2026 under **Administration → Content
Management → NQL API queries**, and each one passed the tenant's NQL
validator before saving. Aura uses the ones marked "Aura" (see
[INTEGRATION-GUIDE.md](INTEGRATION-GUIDE.md), section 4). The rest are
available for later features.

## How to call

```
POST https://<instance>.api.<region>.nexthink.cloud/api/v2/nql/execute
Authorization: Bearer <token>   (OAuth client credentials with the NQL API permission)
Content-Type: application/json
x-utc-times: true

{ "queryId": "#device_inventory", "parameters": { "device_name": "LAPTOP-123" } }
```

Every query takes `$device_name`, except `#remote_action_result`, which takes
`$request_id`. Event tables cover the past 30 days, which is Nexthink's event
retention.

## Query list

| Query ID | Source table | Returns | Aura |
|---|---|---|---|
| #device_inventory | devices | Identity, AD, OS, hardware, serials, collector, virtualization, public IP, location, last user, last boot | ✔ (required) |
| #device_cpus | device.cpus | CPU model, cores, logical processors, frequency | ✔ |
| #device_disks | device.disks | Disk name, type, capacity, bootable | |
| #device_volumes | device.volumes | Volume name, system, capacity, usage | |
| #device_gpus | device.gpus | GPU name, memory | |
| #device_monitors | device.monitors | Vendor, serial, size, resolution | |
| #device_antiviruses | device.antiviruses | AV name, up to date, real-time protection | ✔ |
| #device_firewalls | device.firewalls | Firewall name, real-time protection | ✔ |
| #device_local_admins | device.local_admins | Local admin accounts | |
| #device_installed_packages | package.installed_packages | Installed software | |
| #device_package_installations | package.installations | Installs, past 30 days | |
| #device_package_uninstallations | package.uninstallations | Uninstalls, past 30 days | |
| #device_services | service.installed_services | Services, path, startup type | |
| #device_performance_daily | device_performance.events | Daily CPU, memory, memory pressure, system drive, disk latency, 30 days | ✔ |
| #device_boots | device_performance.boots | Boot time, type, duration | |
| #device_hard_resets | device_performance.hard_resets | Hard resets | |
| #device_system_crashes | device_performance.system_crashes | BSODs with error codes | ✔ |
| #device_app_crashes | execution.crashes | Binary/app crashes | ✔ |
| #device_app_freezes | execution.freezes | Binary/app freezes with duration | |
| #device_connectivity_daily | connectivity.events | Daily Wi-Fi signal and receive/transmit rate | |
| #device_remote_actions | remote_action.executions | Remote action runs on the device | ✔ |
| #device_workflows | workflow.executions | Workflow runs on the device | |
| #remote_action_result | remote_action.executions | Outputs of one remote action run (by $request_id) | ✔ |

## NQL text

### #device_inventory
```
devices
| where device.name == $device_name
| list device.name, device.uid, device.sid, device.entity, device.dns_name, device.distinguished_name, device.group_name, device.ad_site, device.first_seen, device.last_seen, device.days_since_last_seen, device.collector.uid, device.collector.version, device.collector.local_ip, device.operating_system.name, device.operating_system.platform, device.operating_system.build, device.operating_system.architecture, device.operating_system.last_update, device.hardware.manufacturer, device.hardware.model, device.hardware.type, device.hardware.memory, device.hardware.chassis_serial_number, device.hardware.bios_serial_number, device.virtualization.type, device.virtualization.hypervisor_name, device.public_ip.ip_address, device.public_ip.country, device.public_ip.city, device.public_ip.isp, device.location.site, device.location.country, device.connectivity.last_connectivity_type, device.connectivity.last_local_ip, device.login.last_login_user_name, device.boot.last_full_boot_time, device.boot.last_full_boot_duration, device.boot.days_since_last_full_boot
```

### #device_cpus
```
device.cpus
| where device.name == $device_name
| list device.name, name, number_of_cores, number_of_logical_processors, frequency
```

### #device_disks
```
device.disks
| where device.name == $device_name
| list device.name, name, type, capacity, is_bootable
```

### #device_volumes
```
device.volumes
| where device.name == $device_name
| list device.name, name, system, capacity, usage
```

### #device_gpus
```
device.gpus
| where device.name == $device_name
| list device.name, name, memory
```

### #device_monitors
```
device.monitors
| where device.name == $device_name
| list device.name, name, vendor, serial_number, diagonal_size, horizontal_resolution, vertical_resolution
```

### #device_antiviruses
```
device.antiviruses
| where device.name == $device_name
| list device.name, name, is_up_to_date, real_time_protection
```

### #device_firewalls
```
device.firewalls
| where device.name == $device_name
| list device.name, name, real_time_protection
```

### #device_local_admins
```
device.local_admins
| where device.name == $device_name
| list device.name, name, type
```

### #device_installed_packages
```
package.installed_packages
| where device.name == $device_name
| list device.name, package.name, package.version, package.publisher, package.platform, package.type
```

### #device_package_installations
```
package.installations during past 30d
| where device.name == $device_name
| list time, device.name, package.name, package.version, package.publisher
```

### #device_package_uninstallations
```
package.uninstallations during past 30d
| where device.name == $device_name
| list time, device.name, package.name, package.version, package.publisher
```

### #device_services
```
service.installed_services
| where device.name == $device_name
| list device.name, service.name, service.display_name, service.description, service.path, startup_type
```

### #device_performance_daily
```
device_performance.events during past 30d
| where device.name == $device_name
| summarize avg_cpu_usage = cpu_usage.avg(), max_cpu_usage = cpu_usage.max(), avg_used_memory = used_memory.avg(), avg_free_memory = free_memory.avg(), avg_memory_pressure = memory_pressure.avg(), avg_system_drive_usage = system_drive_usage.avg(), avg_system_drive_free_space = system_drive_free_space.avg(), avg_disk_read_latency = disk_read_latency.avg(), avg_disk_write_latency = disk_write_latency.avg() by 1d
```

### #device_boots
```
device_performance.boots during past 30d
| where device.name == $device_name
| list time, device.name, type, duration
```

### #device_hard_resets
```
device_performance.hard_resets during past 30d
| where device.name == $device_name
| list time, device.name, number_of_hard_resets
```

### #device_system_crashes
```
device_performance.system_crashes during past 30d
| where device.name == $device_name
| list time, device.name, label, error_code, error_code_hexadecimal, number_of_system_crashes
```

### #device_app_crashes
```
execution.crashes during past 30d
| where device.name == $device_name
| list time, device.name, binary.name, binary.version, application.name, number_of_crashes
```

### #device_app_freezes
```
execution.freezes during past 30d
| where device.name == $device_name
| list time, device.name, binary.name, binary.version, application.name, duration
```

### #device_connectivity_daily
```
connectivity.events during past 30d
| where device.name == $device_name
| summarize avg_wifi_signal_strength = wifi.signal_strength.avg(), avg_wifi_receive_rate = wifi.receive_rate.avg(), avg_wifi_transmission_rate = wifi.transmission_rate.avg() by 1d
```

### #device_remote_actions
```
remote_action.executions during past 30d
| where device.name == $device_name
| list request_time, device.name, remote_action.name, status, status_details, purpose, request_id
```

### #device_workflows
```
workflow.executions during past 30d
| where device.name == $device_name
| list request_time, device.name, workflow.name, status, status_details, execution_id
```

### #remote_action_result
```
remote_action.executions during past 1d
| where request_id == $request_id
| list request_time, device.name, remote_action.name, status, status_details, outputs
```
