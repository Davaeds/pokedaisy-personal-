// GPL-3.0. See boundless.h; the app's NdsArt.readBoundless in C++, keep in sync.
#include "boundless.h"
#include <algorithm>
#include <cstring>
#include <memory>
#include <stdexcept>
#include "cart.h"
#include "pk_nds_field.h"
#include "pk_nds_itcm_image.h"

namespace {
using Bytes=std::vector<uint8_t>;
std::unique_ptr<DsBoundless> loaded;

unsigned u16(const Bytes& b,size_t p){return b.at(p)|unsigned(b.at(p+1))<<8;}
uint32_t u32(const Bytes& b,size_t p){return u16(b,p)|uint32_t(u16(b,p+2))<<16;}
uint32_t crc32(const uint8_t* p,size_t n){
  uint32_t crc=~0u;
  while(n--){
    crc^=*p++;
    for(int k=0;k<8;++k)crc=crc>>1^(0xEDB88320u&-(crc&1));
  }
  return ~crc;
}
int portable(int type){return type>=9?type+1:type;}

// BoundlessBlack2.buildOf: the header's ARM9 offset and size, then the CRC32 of those bytes from the row's own start.
const PkNdsBoundlessBuild* build_of(const Bytes& rom){
  if(!pk_nds_boundless_black2(rom.data(),uint32_t(rom.size())))return nullptr;
  const uint32_t offset=u32(rom,0x20),size=u32(rom,0x2c);
  if(offset>rom.size() || size>rom.size()-offset)return nullptr;
  for(const auto& b:PK_NDS_BOUNDLESS_BUILDS)
    if(b.arm9Offset==offset && b.arm9Size==size && b.crcFrom<size &&
       crc32(rom.data()+offset+b.crcFrom,size-b.crcFrom)==b.arm9Crc)return &b;
  return nullptr;
}

std::unique_ptr<DsBoundless> read(const Bytes& rom){
  const auto* build=build_of(rom);
  if(!build)return nullptr;
  try{
    auto out=std::make_unique<DsBoundless>();
    out->build=build;
    const Bytes arm9=pk_nds_arm9_image(rom.data(),rom.size());
    const size_t added=DS_BOUNDLESS_LAST-DS_BOUNDLESS_FIRST+1;
    if(arm9.size()<build->chart+out->chart.size() || arm9.size()<build->newSpecies+added*2)return nullptr;
    std::copy_n(arm9.begin()+build->chart,out->chart.size(),out->chart.begin());
    for(size_t i=0;i<added;++i)out->iconBanks.push_back(uint8_t(u16(arm9,build->newSpecies+i*2)>>14));

    // NameBanks' Black 2 numbers.
    const auto text=ds_cart::file(rom,"/a/0/0/2");
    const auto lines=[&](int bank,int last){return ds_cart::gen5_text(ds_cart::member(text,bank),last);};
    out->species=lines(90,DS_BOUNDLESS_LAST);
    out->moves=lines(403,2047);
    out->items=lines(64,4095);
    out->abilities=lines(374,1023);
    out->records=ds_move_records(rom,DsGame::Black2,true);
    if(out->species.size()<=DS_BOUNDLESS_LAST || out->moves.size()<=559 || out->items.size()<=638 ||
       out->abilities.size()<=164 || out->records.empty())return nullptr;

    const auto personal=ds_cart::file(rom,"/a/0/1/6");
    out->types.assign(DS_BOUNDLESS_LAST+1,{-1,-1});
    for(int id=1;id<=DS_BOUNDLESS_LAST;++id){
      if(!ds_boundless_species(id))continue;
      const auto record=ds_cart::member(personal,id);
      if(record.size()<8 || record[6]>17 || record[7]>17)return nullptr;
      out->types[id]={portable(record[6]),portable(record[7])};
    }

    // The zone table's 48-byte records: the place's name line, nine bits of the word at +0x1A (the game has more than
    // 255 places), and the wild set at +0x14 (NdsArt.hackTables), whose first eight bytes a season are the rates.
    const auto zones=ds_cart::member(ds_cart::file(rom,"/a/0/1/2"),0);
    const auto names=lines(109,511);
    const auto sets=ds_cart::file(rom,"/a/1/2/7");
    const unsigned setCount=ds_cart::members(sets);
    for(size_t zone=0;zone<zones.size()/48;++zone){
      const unsigned line=u16(zones,zone*48+0x1a)&0x1ff,set=u16(zones,zone*48+0x14)&0x1fff;
      out->places.push_back(line<names.size()?names[line]:"");
      if(set>=setCount)continue;
      const auto wild=ds_cart::member(sets,set);
      if(wild.size()<0xe8)continue;
      for(int season=0;season<4;++season){
        const size_t at=wild.size()>=0xe8*4?season*0xe8:0;
        auto& rates=out->wildRates[season];
        rates.push_back(int32_t(zone));
        rates.push_back(int32_t(u32(wild,at)));
        rates.push_back(int32_t(u32(wild,at+4)&0xffffff));
      }
    }
    return out;
  }catch(const std::exception&){return nullptr;}
}
}

DsGame ds_companion_cart(const char* digest,const std::vector<uint8_t>& rom){
  loaded.reset();
  const DsGame game=ds_companion_game(digest);
  if(game!=DsGame::Unsupported || rom.size()<0x200)return game;
  loaded=read(rom);
  return loaded?DsGame::Boundless:DsGame::Unsupported;
}
const DsBoundless* ds_boundless(DsGame game){return game==DsGame::Boundless?loaded.get():nullptr;}
bool ds_boundless_species(int id){return (id>=1 && id<=649) || (id>=DS_BOUNDLESS_FIRST && id<=DS_BOUNDLESS_LAST);}
int ds_boundless_icon(int species){return species>=DS_BOUNDLESS_FIRST?species+41:species;}
std::vector<DsMoveRecord> ds_companion_moves(const std::vector<uint8_t>& rom,DsGame game){
  const auto* b=ds_boundless(game);
  return b?b->records:ds_move_records(rom,game);
}
std::vector<std::string> ds_companion_abilities(const std::vector<uint8_t>& rom,DsGame game){
  const auto* b=ds_boundless(game);
  return b?b->abilities:ds_ability_names(rom,game);
}
